import { GitHubClient, mapConcurrent } from "./client.js";
import { formatNotifications, formatRadarItems, formatRankedComments } from "./format.js";
import { parseIssueTarget, rankComments, rankNotifications, rankRadarItems } from "./scoring.js";
import type { GitHubComment, GitHubIssueItem, GitHubNotification, OutputFormat } from "./types.js";

export interface InboxOptions {
  format: OutputFormat;
  limit: number;
  reason?: string;
  repo?: string;
  excludeBots: boolean;
  unreadOnly: boolean;
  markRead: boolean;
  unsubscribe: boolean;
  dryRun: boolean;
}

export async function runInbox(client: GitHubClient, opts: InboxOptions): Promise<string> {
  const query = opts.unreadOnly ? "/notifications?all=false" : "/notifications?all=true";
  const { items } = await client.getAllPages<GitHubNotification>(query, 5);
  const ranked = rankNotifications(items, {
    reason: opts.reason,
    repo: opts.repo,
    excludeBots: opts.excludeBots,
    unreadOnly: opts.unreadOnly,
  }).slice(0, opts.limit);

  if ((opts.markRead || opts.unsubscribe) && ranked.length > 0 && !opts.dryRun) {
    await mapConcurrent(ranked, client.concurrency, async (n) => {
      if (opts.markRead && n.unread) {
        await client.request("PATCH", `/notifications/threads/${n.id}`);
      }
      if (opts.unsubscribe) {
        await client.request("DELETE", `/notifications/threads/${n.id}/subscription`);
      }
    });
  }

  const output = formatNotifications(ranked, opts.format);
  if (opts.format === "json") return output;

  const actionNote =
    opts.markRead || opts.unsubscribe
      ? opts.dryRun
        ? `\n[dry-run] Would update ${ranked.length} notification thread(s).`
        : `\nUpdated ${ranked.length} notification thread(s).`
      : "";
  return `${output}${actionNote}`;
}

export interface ScanOptions {
  format: OutputFormat;
  limit: number;
  repos?: string[];
  org?: string;
  user?: string;
  mine: boolean;
  kind: "issue" | "pr" | "both";
  label?: string;
  author?: string;
  staleDays: number;
  minReactions: number;
  unassigned: boolean;
  sort: "priority" | "reactions" | "updated" | "comments";
  maxRepos: number;
}

interface RepoSummary {
  full_name: string;
  archived?: boolean;
  open_issues_count?: number;
}

export async function runScan(client: GitHubClient, opts: ScanOptions): Promise<string> {
  let repoNames: string[] = [];
  if (opts.repos && opts.repos.length > 0) {
    repoNames = opts.repos;
  } else {
    const endpoint = opts.org
      ? `/orgs/${encodeURIComponent(opts.org)}/repos?type=all&sort=pushed`
      : opts.user
        ? `/users/${encodeURIComponent(opts.user)}/repos?type=owner&sort=pushed`
        : `/user/repos?affiliation=owner,collaborator&sort=pushed`;
    const { items: repos } = await client.getAllPages<RepoSummary>(endpoint, 3);
    repoNames = repos
      .filter((r) => !r.archived && (r.open_issues_count === undefined || r.open_issues_count > 0))
      .slice(0, opts.maxRepos)
      .map((r) => r.full_name);
  }

  const issueSort =
    opts.sort === "reactions" || opts.sort === "priority" || opts.minReactions > 0
      ? "comments"
      : "updated";
  const perRepoIssues = await mapConcurrent(repoNames, client.concurrency, async (fullName) => {
    const { items } = await client.getAllPages<GitHubIssueItem>(
      `/repos/${fullName}/issues?state=open&sort=${issueSort}&direction=desc`,
      3
    );
    return items;
  });

  const allItems = perRepoIssues.flat();
  const ranked = rankRadarItems(allItems, {
    kind: opts.kind,
    label: opts.label,
    author: opts.author,
    staleDays: opts.staleDays,
    minReactions: opts.minReactions,
    unassigned: opts.unassigned,
    sort: opts.sort,
  }).slice(0, opts.limit);

  return formatRadarItems(ranked, opts.format);
}

export interface MineOptions {
  format: OutputFormat;
  top: number;
  codeOnly: boolean;
  minScore?: number;
}

export async function runMine(
  client: GitHubClient,
  targetInput: string,
  opts: MineOptions
): Promise<string> {
  const target = parseIssueTarget(targetInput);
  if (!target) {
    throw new Error(
      `Invalid issue/PR target "${targetInput}". Expected owner/repo#123 or https://github.com/owner/repo/issues/123`
    );
  }

  const issueRes = await client.request<GitHubIssueItem>(
    "GET",
    `/repos/${target.owner}/${target.repo}/issues/${target.number}`
  );
  const { items: comments } = await client.getAllPages<GitHubComment>(
    `/repos/${target.owner}/${target.repo}/issues/${target.number}/comments`,
    15
  );

  const ranked = rankComments(comments, {
    codeOnly: opts.codeOnly,
    minScore: opts.minScore,
  }).slice(0, opts.top);

  return formatRankedComments(ranked, opts.format, `${target.owner}/${target.repo}#${target.number}: ${issueRes.data.title}`);
}

export async function runDoctor(
  client: GitHubClient,
  tokenSource: "env" | "gh-cli" | "none"
): Promise<string> {
  const rlRes = await client.request<{
    resources: { core: { limit: number; remaining: number; reset: number } };
  }>("GET", "/rate_limit");
  const core = rlRes.data.resources.core;
  const resetIso = new Date(core.reset * 1000).toISOString();
  const stats = client.cache.stats();
  return [
    `gh-radar doctor`,
    `  auth source : ${tokenSource}`,
    `  rate limit  : ${core.remaining}/${core.limit} remaining (resets ${resetIso})`,
    `  cache dir   : ${stats.dir}`,
    `  cache items : ${stats.entries} files (${(stats.bytes / 1024).toFixed(1)} KB)`,
  ].join("\n");
}
