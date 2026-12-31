import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DiskCache } from "../cache.js";
import { GitHubClient } from "../client.js";
import { rankComments, rankNotifications, rankRadarItems } from "../scoring.js";
import type { GitHubComment, GitHubIssueItem, GitHubNotification } from "../types.js";

async function main(): Promise<void> {
  // 1. Network / Pagination Benchmark: Sequential uncached vs Concurrent + ETag cached (20 pages, 20ms simulated RTT)
  const tmp = mkdtempSync(join(tmpdir(), "gh-radar-bench-"));
  try {
    const pages = 20;
    const simLatencyMs = 20;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const etag = `"etag-${url}"`;
      if (headers.get("If-None-Match") === etag) {
        return new Response(null, { status: 304 });
      }
      await new Promise((r) => setTimeout(r, simLatencyMs));
      return new Response(JSON.stringify([{ id: url }]), {
        status: 200,
        headers: {
          etag,
          link: `<https://api.github.com/items?page=${pages}>; rel="last"`,
        },
      });
    };

    const seqClient = new GitHubClient({
      cache: new DiskCache(tmp, false),
      concurrency: 1,
      fetchImpl: mockFetch,
    });
    const t0 = performance.now();
    await seqClient.getAllPages("/items", pages);
    const seqMs = performance.now() - t0;

    const fastClient = new GitHubClient({
      cache: new DiskCache(tmp, true),
      concurrency: 8,
      fetchImpl: mockFetch,
    });
    const t1 = performance.now();
    await fastClient.getAllPages("/items", pages);
    const coldConcMs = performance.now() - t1;

    const t2 = performance.now();
    await fastClient.getAllPages("/items", pages);
    const warmCacheMs = performance.now() - t2;

    console.log(`=== Pagination & Cache Benchmark (${pages} pages @ ${simLatencyMs}ms simulated RTT) ===`);
    console.log(`  Sequential uncached (c=1) : ${seqMs.toFixed(1)} ms`);
    console.log(`  Concurrent cold (c=8)     : ${coldConcMs.toFixed(1)} ms (${(seqMs / coldConcMs).toFixed(1)}x faster)`);
    console.log(`  ETag 304 warm cache (c=8) : ${warmCacheMs.toFixed(1)} ms (${(seqMs / warmCacheMs).toFixed(1)}x faster)`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 2. Pure Scoring Throughput Benchmark: 20,000 items across all 3 engines
  const now = Date.now();
  const notifs: GitHubNotification[] = Array.from({ length: 20_000 }, (_, i) => ({
    id: String(i),
    unread: i % 2 === 0,
    reason: i % 3 === 0 ? "review_requested" : "subscribed",
    updated_at: new Date(now - i * 60_000).toISOString(),
    last_read_at: null,
    subject: { title: `PR #${i}`, url: `https://api.github.com/repos/a/b/pulls/${i}`, latest_comment_url: null, type: "PullRequest" },
    repository: { full_name: "a/b", private: false },
    url: `https://api.github.com/notifications/threads/${i}`,
  }));

  const issues: GitHubIssueItem[] = Array.from({ length: 20_000 }, (_, i) => ({
    id: i,
    number: i,
    title: `Issue ${i}`,
    html_url: `https://github.com/a/b/issues/${i}`,
    state: "open",
    created_at: new Date(now - 10_000_000).toISOString(),
    updated_at: new Date(now - i * 10_000).toISOString(),
    comments: i % 50,
    user: { login: "dev" },
    assignee: null,
    labels: [{ name: "bug" }],
    reactions: { total_count: i % 100 },
  }));

  const comments: GitHubComment[] = Array.from({ length: 20_000 }, (_, i) => ({
    id: i,
    html_url: `https://github.com/a/b/issues/1#issuecomment-${i}`,
    body: i % 2 === 0 ? "Workaround:\n```sh\necho ok\n```" : "me too",
    created_at: new Date(now - i * 1000).toISOString(),
    updated_at: new Date(now - i * 1000).toISOString(),
    author_association: "NONE",
    user: { login: "u" },
    reactions: { "+1": i % 40 },
  }));

  const s0 = performance.now();
  rankNotifications(notifs, { excludeBots: true });
  const s1 = performance.now();
  rankRadarItems(issues, { kind: "issue" });
  const s2 = performance.now();
  rankComments(comments, {});
  const s3 = performance.now();

  console.log(`\n=== Scoring Engine Throughput (20,000 items each) ===`);
  console.log(`  rankNotifications : ${(s1 - s0).toFixed(1)} ms`);
  console.log(`  rankRadarItems    : ${(s2 - s1).toFixed(1)} ms`);
  console.log(`  rankComments      : ${(s3 - s2).toFixed(1)} ms`);
}

main();
