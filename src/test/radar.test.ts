import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { redactToken } from "../auth.js";
import { DiskCache } from "../cache.js";
import { GitHubClient, mapConcurrent, parseLastPage } from "../client.js";
import { formatNotifications, formatRadarItems, formatRankedComments } from "../format.js";
import {
  apiUrlToWebUrl,
  parseIssueTarget,
  rankComments,
  rankNotifications,
  rankRadarItems,
  summarizeCommentBody,
} from "../scoring.js";
import type { GitHubComment, GitHubIssueItem, GitHubNotification } from "../types.js";

// Deterministic PRNG (Mulberry32) for reproducible property-based tests
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function forAll(runs: number, seed: number, prop: (rng: () => number, i: number) => void): void {
  const rng = makeRng(seed);
  for (let i = 0; i < runs; i++) {
    prop(rng, i);
  }
}

function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)] as T;
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

test("Property: parseIssueTarget round-trips valid owner/repo#number and URLs", () => {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789-_";
  const randName = (rng: () => number) =>
    Array.from({ length: randInt(rng, 2, 12) }, () => chars[randInt(rng, 0, chars.length - 1)]).join("");

  forAll(250, 101, (rng) => {
    const owner = randName(rng);
    const repo = randName(rng);
    const num = randInt(rng, 1, 999999);
    const kind = pick(rng, ["issues", "pull", "discussions"] as const);

    const p1 = parseIssueTarget(`${owner}/${repo}#${num}`);
    assert.deepEqual(p1, { owner, repo, number: num });

    const p2 = parseIssueTarget(`https://github.com/${owner}/${repo}/${kind}/${num}?foo=bar#issuecomment-1`);
    assert.deepEqual(p2, { owner, repo, number: num });
  });

  assert.equal(parseIssueTarget("not-a-target"), null);
  assert.equal(parseIssueTarget("owner/repo#abc"), null);
  assert.equal(parseIssueTarget("https://example.com/a/b/issues/1"), null);
});

test("Property: redactToken never leaves GitHub tokens or custom secrets intact", () => {
  const prefixes = ["ghp_", "gho_", "ghu_", "ghs_", "ghr_", "github_pat_"];
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_";

  forAll(200, 202, (rng) => {
    const prefix = pick(rng, prefixes);
    const secret = prefix + Array.from({ length: 24 }, () => alpha[randInt(rng, 0, alpha.length - 1)]).join("");
    const msg = `Failed request with Bearer ${secret} on https://api.github.com?t=${secret}`;
    const redacted = redactToken(msg, secret);
    assert.equal(redacted.includes(secret), false);
    assert.equal(redacted.includes("[REDACTED_TOKEN]"), true);
  });
});

test("Property: rankNotifications preserves descending priorityScore and enforces filters", () => {
  const reasons = ["security_alert", "review_requested", "mention", "assign", "ci_activity", "subscribed"];
  const now = Date.UTC(2026, 5, 1);

  forAll(150, 303, (rng) => {
    const count = randInt(rng, 0, 40);
    const input: GitHubNotification[] = Array.from({ length: count }, (_, idx) => {
      const isBot = rng() < 0.35;
      const ageH = randInt(rng, 0, 500);
      return {
        id: String(idx + 1),
        unread: rng() < 0.6,
        reason: pick(rng, reasons),
        updated_at: new Date(now - ageH * 3_600_000).toISOString(),
        last_read_at: null,
        subject: {
          title: isBot ? `chore(deps): bump pkg-${idx} from 1.0 to 2.0` : `Fix bug #${idx}`,
          url: `https://api.github.com/repos/acme/app/pulls/${idx + 1}`,
          latest_comment_url: null,
          type: "PullRequest",
        },
        repository: { full_name: rng() < 0.5 ? "acme/app" : "acme/docs", private: false },
        url: `https://api.github.com/notifications/threads/${idx + 1}`,
      };
    });

    const ranked = rankNotifications(input, { excludeBots: true, unreadOnly: true }, now);
    for (let i = 0; i < ranked.length; i++) {
      const item = ranked[i]!;
      assert.equal(item.unread, true);
      assert.equal(item.isBot, false);
      if (i > 0) {
        assert.ok(ranked[i - 1]!.priorityScore >= item.priorityScore);
      }
    }
  });
});

test("Property: rankRadarItems enforces all filter predicates and monotonic sort order", () => {
  const now = Date.UTC(2026, 5, 1);

  forAll(150, 404, (rng) => {
    const items: GitHubIssueItem[] = Array.from({ length: randInt(rng, 0, 40) }, (_, idx) => {
      const isPr = rng() < 0.4;
      const stale = randInt(rng, 0, 120);
      const totalReacts = randInt(rng, 0, 300);
      const hasAssignee = rng() < 0.5;
      return {
        id: idx + 1,
        number: idx + 1,
        title: `Item ${idx}`,
        html_url: `https://github.com/org/repo-${idx % 3}/${isPr ? "pull" : "issues"}/${idx + 1}`,
        state: "open",
        created_at: new Date(now - (stale + 5) * 86_400_000).toISOString(),
        updated_at: new Date(now - stale * 86_400_000).toISOString(),
        comments: randInt(rng, 0, 50),
        user: { login: rng() < 0.5 ? "alice" : "bob" },
        assignee: hasAssignee ? { login: "maintainer" } : null,
        labels: rng() < 0.5 ? [{ name: "bug" }] : [{ name: "enhancement" }],
        reactions: { total_count: totalReacts },
        pull_request: isPr ? { url: "https://api.github.com/..." } : undefined,
      };
    });

    const minReactions = 20;
    const staleDays = 10;
    const ranked = rankRadarItems(
      items,
      { kind: "issue", label: "bug", minReactions, staleDays, unassigned: true, sort: "reactions" },
      now
    );

    for (let i = 0; i < ranked.length; i++) {
      const it = ranked[i]!;
      assert.equal(it.kind, "issue");
      assert.ok(it.labels.includes("bug"));
      assert.ok(it.reactions >= minReactions);
      assert.ok(it.staleDays >= staleDays);
      assert.equal(it.assignees.length, 0);
      if (i > 0) {
        assert.ok(ranked[i - 1]!.reactions >= it.reactions);
      }
    }
  });
});

test("Property: rankComments and summarizeCommentBody clean markdown and preserve score order", () => {
  forAll(150, 505, (rng) => {
    const comments: GitHubComment[] = Array.from({ length: randInt(rng, 0, 30) }, (_, idx) => {
      const hasCode = rng() < 0.5;
      return {
        id: idx + 1,
        html_url: `https://github.com/a/b/issues/1#issuecomment-${idx + 1}`,
        body: hasCode
          ? `Here is a **solution**:\n\`\`\`sh\nexport FOO=bar\n\`\`\`\nWorks!`
          : `I also have this __problem__ ~~sometimes~~`,
        created_at: new Date(Date.UTC(2026, 0, idx + 1)).toISOString(),
        updated_at: new Date(Date.UTC(2026, 0, idx + 1)).toISOString(),
        author_association: pick(rng, ["OWNER", "MEMBER", "NONE"]),
        user: { login: `user${idx}` },
        reactions: {
          "+1": randInt(rng, 0, 50),
          heart: randInt(rng, 0, 10),
          rocket: randInt(rng, 0, 10),
          "-1": randInt(rng, 0, 5),
        },
      };
    });

    const ranked = rankComments(comments, { codeOnly: true });
    for (let i = 0; i < ranked.length; i++) {
      const c = ranked[i]!;
      assert.equal(c.hasCodeBlock, true);
      assert.equal(c.excerpt.includes("**"), false);
      assert.equal(c.excerpt.includes("__"), false);
      if (i > 0) {
        assert.ok(ranked[i - 1]!.score >= c.score);
      }
    }
  });

  const long = summarizeCommentBody("**bold** and [link](https://example.com) " + "x".repeat(200), 50);
  assert.ok(long.length <= 50);
  assert.equal(long.includes("**"), false);
});

test("Property: mapConcurrent preserves output order and respects concurrency bound", async () => {
  const items = Array.from({ length: 25 }, (_, i) => i);
  let active = 0;
  let maxActive = 0;
  const concurrency = 4;

  const res = await mapConcurrent(items, concurrency, async (x) => {
    active++;
    if (active > maxActive) maxActive = active;
    await new Promise((r) => setTimeout(r, (25 - x) % 5));
    active--;
    return x * 2;
  });

  assert.ok(maxActive <= concurrency);
  assert.deepEqual(res, items.map((x) => x * 2));
});

test("Unit: parseLastPage & apiUrlToWebUrl handle valid and malformed inputs", () => {
  assert.equal(
    parseLastPage('<https://api.github.com/items?page=2>; rel="next", <https://api.github.com/items?page=14>; rel="last"'),
    14
  );
  assert.equal(parseLastPage(null), 1);
  assert.equal(parseLastPage("garbage"), 1);

  assert.equal(
    apiUrlToWebUrl("https://api.github.com/repos/cli/cli/pulls/659", "cli/cli"),
    "https://github.com/cli/cli/pull/659"
  );
  assert.equal(
    apiUrlToWebUrl("https://api.github.com/repos/cli/cli/issues/5317", "cli/cli"),
    "https://github.com/cli/cli/issues/5317"
  );
});

test("Integration: GitHubClient uses ETag 304 cache and parallel pagination", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "gh-radar-test-"));
  try {
    const cache = new DiskCache(tmp, true);
    let calls = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      calls++;
      const url = String(input);
      const headers = new Headers(init?.headers);
      if (/[?&]page=1(&|$)/.test(url) && headers.get("If-None-Match") === '"etag-p1"') {
        return new Response(null, { status: 304, headers: { "x-ratelimit-limit": "5000", "x-ratelimit-remaining": "4999", "x-ratelimit-reset": "1900000000" } });
      }
      if (/[?&]page=1(&|$)/.test(url)) {
        return new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), {
          status: 200,
          headers: {
            etag: '"etag-p1"',
            link: '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=3>; rel="last"',
          },
        });
      }
      if (/[?&]page=2(&|$)/.test(url)) {
        return new Response(JSON.stringify([{ id: 3 }]), { status: 200, headers: { etag: '"etag-p2"' } });
      }
      return new Response(JSON.stringify([{ id: 4 }]), { status: 200, headers: { etag: '"etag-p3"' } });
    };

    const client = new GitHubClient({ token: "ghp_test1234567890", cache, fetchImpl: mockFetch, concurrency: 3 });
    const first = await client.getAllPages<{ id: number }>("/x");
    assert.deepEqual(first.items.map((x) => x.id), [1, 2, 3, 4]);
    assert.equal(first.cacheHits, 0);

    // Second call should hit 304 on page 1
    const second = await client.getAllPages<{ id: number }>("/x");
    assert.deepEqual(second.items.map((x) => x.id), [1, 2, 3, 4]);
    assert.ok(second.cacheHits >= 1);
    assert.ok(calls >= 4);

    // Formatters produce valid JSON and Markdown
    const jsonOut = formatNotifications([], "json");
    assert.equal(jsonOut, "[]");
    assert.equal(formatRadarItems([], "table"), "No matching issues or pull requests.");
    assert.equal(formatRankedComments([], "markdown"), "No matching comments found.");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});


test("Cache responses are isolated between credentials and anonymous use", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "gh-radar-test-"));
  try {
    const cache = new DiskCache(tmp);
    const clients = ["fixture-account-a", "fixture-account-b", null].map(token => new GitHubClient({ token, cache, fetchImpl: async (_input, init) => {
      const headers = new Headers(init?.headers);
      // Some endpoints reuse strong ETags across identities.
      if (headers.has("If-None-Match")) return new Response(null, { status: 304 });
      return new Response(JSON.stringify({ identity: token }), { headers: { etag: '\"same-etag\"' } });
    } }));
    for (const [i, token] of ["fixture-account-a", "fixture-account-b", null].entries()) {
      const first = await clients[i]!.request<{ identity: string | null }>("GET", "/notifications");
      assert.equal(first.data.identity, token);
      assert.equal(first.fromCache, false);
      const second = await clients[i]!.request<{ identity: string | null }>("GET", "/notifications");
      assert.equal(second.data.identity, token);
      assert.equal(second.fromCache, true);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("An authenticated client rejects arbitrary absolute URL origins before fetch", async () => {
  let calls = 0;
  const client = new GitHubClient({ token: "fixture-token", cache: new DiskCache(undefined, false), fetchImpl: async () => {
    calls++; return new Response("{}");
  } });
  await assert.rejects(client.request("GET", "https://example.invalid/"), /configured origin/);
  await assert.rejects(client.request("GET", "https://user:password@api.github.com/"), /configured origin/);
  assert.equal(calls, 0);
  await client.request("GET", "https://api.github.com/rate_limit");
  assert.equal(calls, 1);
});
