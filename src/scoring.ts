import type {
  GitHubComment,
  GitHubIssueItem,
  GitHubNotification,
  IssueTarget,
  RadarItem,
  RankedComment,
  RankedNotification,
} from "./types.js";

const REASON_WEIGHTS: Record<string, number> = {
  security_alert: 100,
  review_requested: 90,
  mention: 80,
  team_mention: 75,
  assign: 70,
  author: 60,
  comment: 50,
  state_change: 40,
  manual: 30,
  ci_activity: 20,
  subscribed: 10,
};

const ASSOCIATION_BOOST: Record<string, number> = {
  OWNER: 6,
  MEMBER: 5,
  COLLABORATOR: 4,
  CONTRIBUTOR: 2,
};

const BOT_TITLE_RE = /\b(bump|chore\(deps\)|dependabot|renovate|release-please)\b/i;

/** Parses `owner/repo#123` or `https://github.com/owner/repo/(issues|pull)/123`. */
export function parseIssueTarget(input: string): IssueTarget | null {
  const trimmed = input.trim();
  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)#(\d+)$/);
  if (shortMatch?.[1] && shortMatch[2] && shortMatch[3]) {
    return {
      owner: shortMatch[1],
      repo: shortMatch[2],
      number: Number.parseInt(shortMatch[3], 10),
    };
  }
  const urlMatch = trimmed.match(
    /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/(?:issues|pull|discussions)\/(\d+)(?:[/?#].*)?$/i
  );
  if (urlMatch?.[1] && urlMatch[2] && urlMatch[3]) {
    return {
      owner: urlMatch[1],
      repo: urlMatch[2],
      number: Number.parseInt(urlMatch[3], 10),
    };
  }
  return null;
}

/** Converts a GitHub API subject URL to a clickable GitHub web URL. */
export function apiUrlToWebUrl(apiUrl: string | null, repoFullName: string): string {
  if (!apiUrl) return `https://github.com/${repoFullName}`;
  const m = apiUrl.match(/\/repos\/([^/]+\/[^/]+)\/(issues|pulls|commits|releases)\/([^/]+)$/);
  if (!m?.[1] || !m[2] || !m[3]) return `https://github.com/${repoFullName}`;
  const kind = m[2] === "pulls" ? "pull" : m[2] === "commits" ? "commit" : m[2];
  return `https://github.com/${m[1]}/${kind}/${m[3]}`;
}

export interface NotificationFilter {
  reason?: string;
  repo?: string;
  excludeBots?: boolean;
  unreadOnly?: boolean;
}

/** Scores, filters, and sorts notifications in a single linear pass + O(K log K) sort. */
export function rankNotifications(
  notifications: readonly GitHubNotification[],
  filter: NotificationFilter = {},
  nowMs = Date.now()
): RankedNotification[] {
  const reasonFilter = filter.reason?.toLowerCase();
  const repoFilter = filter.repo?.toLowerCase();
  const out: RankedNotification[] = [];

  for (const n of notifications) {
    if (filter.unreadOnly && !n.unread) continue;
    if (reasonFilter && n.reason.toLowerCase() !== reasonFilter) continue;
    if (repoFilter && !n.repository.full_name.toLowerCase().includes(repoFilter)) continue;

    const isBot = BOT_TITLE_RE.test(n.subject.title);
    if (filter.excludeBots && isBot) continue;

    const updatedMs = Date.parse(n.updated_at) || nowMs;
    const ageHours = Math.max(0, (nowMs - updatedMs) / 3_600_000);
    const baseWeight = REASON_WEIGHTS[n.reason] ?? 25;
    const unreadBonus = n.unread ? 25 : 0;
    const botPenalty = isBot ? -35 : 0;
    const freshness = Math.max(0, 20 - Math.log2(1 + ageHours) * 3);
    const priorityScore = Math.round((baseWeight + unreadBonus + botPenalty + freshness) * 10) / 10;

    out.push({
      id: n.id,
      repo: n.repository.full_name,
      type: n.subject.type,
      reason: n.reason,
      title: n.subject.title,
      unread: n.unread,
      updatedAt: n.updated_at,
      ageHours: Math.round(ageHours * 10) / 10,
      priorityScore,
      isBot,
      webUrl: apiUrlToWebUrl(n.subject.url, n.repository.full_name),
      apiUrl: n.subject.url,
    });
  }

  out.sort((a, b) => b.priorityScore - a.priorityScore || b.updatedAt.localeCompare(a.updatedAt));
  return out;
}

export interface ScanFilter {
  kind?: "issue" | "pr" | "both";
  label?: string;
  author?: string;
  staleDays?: number;
  minReactions?: number;
  unassigned?: boolean;
  sort?: "priority" | "reactions" | "updated" | "comments";
}

function repoFromIssue(item: GitHubIssueItem): string {
  if (item.repository_url) {
    const parts = item.repository_url.split("/");
    if (parts.length >= 2) {
      return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
    }
  }
  const m = item.html_url.match(/github\.com\/([^/]+\/[^/]+)\//);
  return m?.[1] ?? "unknown/repo";
}

/** Filters and ranks cross-repo issues and pull requests. */
export function rankRadarItems(
  items: readonly GitHubIssueItem[],
  filter: ScanFilter = {},
  nowMs = Date.now()
): RadarItem[] {
  const kindFilter = filter.kind ?? "both";
  const labelFilter = filter.label?.toLowerCase();
  const authorFilter = filter.author?.toLowerCase();
  const minStale = filter.staleDays ?? 0;
  const minReactions = filter.minReactions ?? 0;
  const out: RadarItem[] = [];

  for (const item of items) {
    const kind: "issue" | "pr" = item.pull_request ? "pr" : "issue";
    if (kindFilter !== "both" && kind !== kindFilter) continue;

    const author = item.user?.login ?? "unknown";
    if (authorFilter && author.toLowerCase() !== authorFilter) continue;

    const assignees = (item.assignees && item.assignees.length > 0
      ? item.assignees
      : item.assignee
        ? [item.assignee]
        : []
    ).map((a) => a.login);
    if (filter.unassigned && assignees.length > 0) continue;

    const labels = item.labels.map((l) => (typeof l === "string" ? l : l.name));
    if (labelFilter && !labels.some((l) => l.toLowerCase() === labelFilter)) continue;

    const reactions = item.reactions?.total_count ?? 0;
    if (reactions < minReactions) continue;

    const updatedMs = Date.parse(item.updated_at) || nowMs;
    const staleDays = Math.max(0, Math.floor((nowMs - updatedMs) / 86_400_000));
    if (staleDays < minStale) continue;

    const priorityScore =
      Math.round((reactions * 3 + item.comments * 0.75 + Math.min(30, staleDays * 0.25) + (assignees.length === 0 ? 5 : 0)) * 10) /
      10;

    out.push({
      repo: repoFromIssue(item),
      number: item.number,
      kind,
      title: item.title,
      author,
      assignees,
      labels,
      reactions,
      comments: item.comments,
      staleDays,
      priorityScore,
      updatedAt: item.updated_at,
      url: item.html_url,
    });
  }

  const sortBy = filter.sort ?? "priority";
  out.sort((a, b) => {
    if (sortBy === "reactions") return b.reactions - a.reactions || b.comments - a.comments;
    if (sortBy === "comments") return b.comments - a.comments || b.reactions - a.reactions;
    if (sortBy === "updated") return b.updatedAt.localeCompare(a.updatedAt);
    return b.priorityScore - a.priorityScore || b.reactions - a.reactions;
  });
  return out;
}

/** Extracts a concise single-line preview from a markdown comment body. */
export function summarizeCommentBody(body: string, maxLen = 140): string {
  const cleaned = body
    .replace(/```[\s\S]*?```/g, " [code] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~)(.*?)\1/g, "$2")
    .replace(/^>+\s?/gm, "")
    .replace(/#+\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

export interface MineFilter {
  codeOnly?: boolean;
  minScore?: number;
}

/** Ranks issue/PR comments by weighted reactions, maintainer status, and workaround signals. */
export function rankComments(
  comments: readonly GitHubComment[],
  filter: MineFilter = {}
): RankedComment[] {
  const minScore = filter.minScore ?? -Infinity;
  const out: RankedComment[] = [];

  for (const c of comments) {
    const r = c.reactions ?? {};
    const plusOne = r["+1"] ?? 0;
    const heart = r.heart ?? 0;
    const rocket = r.rocket ?? 0;
    const hooray = r.hooray ?? 0;
    const laugh = r.laugh ?? 0;
    const confused = r.confused ?? 0;
    const minusOne = r["-1"] ?? 0;
    const hasCodeBlock = /```[\s\S]*?```/.test(c.body);

    if (filter.codeOnly && !hasCodeBlock) continue;

    const assocBoost = ASSOCIATION_BOOST[c.author_association] ?? 0;
    const codeBoost = hasCodeBlock ? 3 : 0;
    const workaroundHint = /\b(workaround|solution|fix|solved|working|use this)\b/i.test(c.body) ? 2 : 0;

    const score =
      Math.round(
        (plusOne * 2 +
          heart * 3 +
          rocket * 3 +
          hooray * 2 +
          laugh * 0.5 -
          confused * 1 -
          minusOne * 2 +
          assocBoost +
          codeBoost +
          workaroundHint) *
          10
      ) / 10;

    if (score < minScore) continue;

    out.push({
      id: c.id,
      author: c.user?.login ?? "ghost",
      association: c.author_association,
      createdAt: c.created_at,
      url: c.html_url,
      score,
      plusOne,
      heart,
      rocket,
      hooray,
      minusOne,
      hasCodeBlock,
      excerpt: summarizeCommentBody(c.body),
      body: c.body,
    });
  }

  out.sort((a, b) => b.score - a.score || b.plusOne - a.plusOne || a.createdAt.localeCompare(b.createdAt));
  return out;
}
