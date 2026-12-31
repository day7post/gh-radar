#!/usr/bin/env node
import { parseArgs } from "node:util";
import { redactToken, resolveGitHubToken } from "./auth.js";
import { DiskCache } from "./cache.js";
import { GitHubClient } from "./client.js";
import { runDoctor, runInbox, runMine, runScan } from "./commands.js";
import type { OutputFormat } from "./types.js";

const VERSION = "1.0.0";

const HELP = `gh-radar v${VERSION}
Fast GitHub notifications triage, cross-repo issue/PR radar, and top-voted workaround miner.

USAGE:
  gh-radar <command> [options]

COMMANDS:
  inbox                   Triage & prioritize GitHub notifications (solves cli/cli#659)
  scan                    Scan open issues/PRs across repos/orgs (solves cli/cli#5317)
  mine <owner/repo#num>   Rank comments by reactions & workarounds on long threads
  doctor                  Check auth, API rate limit, and ETag cache status
  cache [--clear]         Inspect or clear local ETag cache

GLOBAL OPTIONS:
  --format <fmt>          Output format: table | json | markdown (default: table)
  --no-cache              Bypass disk ETag cache
  -c, --concurrency <n>   Max concurrent API requests (default: 6)
  -h, --help              Show help
  -v, --version           Show version

INBOX OPTIONS:
  --unread                Show unread notifications only
  --exclude-bots          Hide Dependabot/Renovate/release-please noise
  --reason <reason>       Filter by reason (review_requested, mention, assign, ci_activity, ...)
  --repo <substr>         Filter by repository name substring
  --limit <n>             Max rows to display (default: 30)
  --mark-read             Mark matched notifications as read
  --unsubscribe           Unsubscribe from matched notification threads
  --dry-run               Preview --mark-read / --unsubscribe without mutating

SCAN OPTIONS:
  --mine                  Scan your owned/collaborator repositories (default if no target)
  --org <org>             Scan all active repositories in an organization
  --user <user>           Scan public repositories for a GitHub user
  --repos <a/b,c/d>       Comma-separated list of repositories
  --kind <kind>           issue | pr | both (default: both)
  --label <name>          Filter by exact label name
  --author <login>        Filter by author login
  --stale-days <n>        Minimum days since last update (default: 0)
  --min-reactions <n>     Minimum total reaction count (default: 0)
  --unassigned            Only show items with no assignees
  --sort <key>            priority | reactions | updated | comments (default: priority)
  --max-repos <n>         Max repositories to scan (default: 25)
  --limit <n>             Max items to display (default: 30)

MINE OPTIONS:
  --top <n>               Top N ranked comments to show (default: 10)
  --code-only             Only include comments containing code blocks
  --min-score <n>         Minimum weighted score threshold
`;

function asFormat(val: string | undefined): OutputFormat {
  if (val === "json" || val === "markdown" || val === "table") return val;
  if (!val) return "table";
  throw new Error(`Invalid --format "${val}". Expected table, json, or markdown.`);
}

function asInt(val: string | undefined, fallback: number, name: string): number {
  if (val === undefined) return fallback;
  const n = Number.parseInt(val, 10);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid --${name} "${val}". Expected non-negative integer.`);
  }
  return n;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
      format: { type: "string" },
      "no-cache": { type: "boolean" },
      concurrency: { type: "string", short: "c" },
      unread: { type: "boolean" },
      "exclude-bots": { type: "boolean" },
      reason: { type: "string" },
      repo: { type: "string" },
      limit: { type: "string" },
      "mark-read": { type: "boolean" },
      unsubscribe: { type: "boolean" },
      "dry-run": { type: "boolean" },
      mine: { type: "boolean" },
      org: { type: "string" },
      user: { type: "string" },
      repos: { type: "string" },
      kind: { type: "string" },
      label: { type: "string" },
      author: { type: "string" },
      "stale-days": { type: "string" },
      "min-reactions": { type: "string" },
      unassigned: { type: "boolean" },
      sort: { type: "string" },
      "max-repos": { type: "string" },
      top: { type: "string" },
      "code-only": { type: "boolean" },
      "min-score": { type: "string" },
      clear: { type: "boolean" },
    },
  });

  if (values.version) {
    console.log(VERSION);
    return;
  }
  const cmd = positionals[0];
  if (values.help || !cmd) {
    console.log(HELP);
    return;
  }

  const { token, source } = resolveGitHubToken();
  const cache = new DiskCache(undefined, !values["no-cache"]);
  const client = new GitHubClient({
    token,
    cache,
    concurrency: asInt(values.concurrency as string | undefined, 6, "concurrency"),
  });
  const format = asFormat(values.format as string | undefined);

  try {
    if (cmd === "inbox") {
      if (!token) {
        throw new Error("`inbox` requires authentication. Run `gh auth login` or set GH_TOKEN.");
      }
      const out = await runInbox(client, {
        format,
        limit: asInt(values.limit as string | undefined, 30, "limit"),
        reason: values.reason as string | undefined,
        repo: values.repo as string | undefined,
        excludeBots: Boolean(values["exclude-bots"]),
        unreadOnly: Boolean(values.unread),
        markRead: Boolean(values["mark-read"]),
        unsubscribe: Boolean(values.unsubscribe),
        dryRun: Boolean(values["dry-run"]),
      });
      console.log(out);
      return;
    }

    if (cmd === "scan") {
      const reposArg = values.repos as string | undefined;
      const repos = reposArg ? reposArg.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
      const kind = (values.kind as string | undefined) ?? "both";
      if (kind !== "issue" && kind !== "pr" && kind !== "both") {
        throw new Error(`Invalid --kind "${kind}". Expected issue, pr, or both.`);
      }
      const sort = (values.sort as string | undefined) ?? "priority";
      if (sort !== "priority" && sort !== "reactions" && sort !== "updated" && sort !== "comments") {
        throw new Error(`Invalid --sort "${sort}".`);
      }
      if (!repos && !values.org && !values.user && !token) {
        throw new Error("`scan --mine` requires authentication. Pass --user, --org, --repos, or set GH_TOKEN.");
      }
      const out = await runScan(client, {
        format,
        limit: asInt(values.limit as string | undefined, 30, "limit"),
        repos,
        org: values.org as string | undefined,
        user: values.user as string | undefined,
        mine: Boolean(values.mine),
        kind,
        label: values.label as string | undefined,
        author: values.author as string | undefined,
        staleDays: asInt(values["stale-days"] as string | undefined, 0, "stale-days"),
        minReactions: asInt(values["min-reactions"] as string | undefined, 0, "min-reactions"),
        unassigned: Boolean(values.unassigned),
        sort,
        maxRepos: asInt(values["max-repos"] as string | undefined, 25, "max-repos"),
      });
      console.log(out);
      return;
    }

    if (cmd === "mine") {
      const target = positionals[1];
      if (!target) {
        throw new Error("Missing target. Usage: gh-radar mine <owner/repo#number|url>");
      }
      const minScoreRaw = values["min-score"] as string | undefined;
      const minScore = minScoreRaw !== undefined ? Number(minScoreRaw) : undefined;
      if (minScore !== undefined && !Number.isFinite(minScore)) {
        throw new Error(`Invalid --min-score "${minScoreRaw}".`);
      }
      const out = await runMine(client, target, {
        format,
        top: asInt(values.top as string | undefined, 10, "top"),
        codeOnly: Boolean(values["code-only"]),
        minScore,
      });
      console.log(out);
      return;
    }

    if (cmd === "doctor") {
      console.log(await runDoctor(client, source));
      return;
    }

    if (cmd === "cache") {
      if (values.clear) {
        const removed = cache.clear();
        console.log(`Cleared ${removed} cached entries from ${cache.dir}`);
      } else {
        const stats = cache.stats();
        console.log(`Cache dir: ${stats.dir}\nEntries: ${stats.entries}\nSize: ${(stats.bytes / 1024).toFixed(1)} KB`);
      }
      return;
    }

    throw new Error(`Unknown command "${cmd}". Run \`gh-radar --help\` for usage.`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${redactToken(msg, token)}`);
    process.exitCode = 1;
  }
}

main();
