# gh-radar

[简体中文](./README.zh-CN.md)

**Fast GitHub notifications triage, cross-repo issue/PR radar, and top-voted workaround miner — in your terminal.**

Zero runtime dependencies. ETag-cached (`304 Not Modified`). Parallel pagination. Works standalone (`gh-radar`) or as a `gh` CLI extension (`gh radar`).

---

## Why `gh-radar` Exists

`gh-radar` directly solves three long-standing, heavily upvoted, still-open GitHub workflow gaps:

1. **Notifications Triage in Terminal** — [`cli/cli#659`](https://github.com/cli/cli/issues/659) *(open since 2020, 173+ reactions)*
   `gh` has no native `notifications` command. `gh-radar inbox` scores notifications by urgency (`security_alert` > `review_requested` > `mention` > `ci_activity`), filters out bot noise (`--exclude-bots`), and supports safe bulk `--mark-read` / `--unsubscribe` with `--dry-run`.
2. **Cross-Repo & Org-Wide Issue/PR Radar** — [`cli/cli#5317`](https://github.com/cli/cli/issues/5317) *(open since 2022)*
   `gh issue list` only works on one repo at a time. `gh-radar scan` fans out concurrently across all your repos, an entire organization (`--org`), or a repo list (`--repos`) to surface stale PRs, high-reaction issues, and unassigned work.
3. **Top-Voted Workaround Mining on Long Threads** — [`isaacs/github#908`](https://github.com/isaacs/github/issues/908) *(open since 2017, 279+ reactions)*
   GitHub doesn't let you sort issue comments by reactions. `gh-radar mine` fetches all comment pages in parallel and ranks comments by weighted reactions (`+1`, `❤️`, `🚀`, `🎉`, minus `-1`), maintainer role, and code-block workaround signals.

---

## Installation

### As a `gh` CLI extension (source build, POSIX shell)
```bash
git clone https://github.com/day7post/gh-radar.git
cd gh-radar
npm ci && npm run build
gh extension install .
gh radar --help
```

Keep this local checkout available. On Windows, use the standalone npm-linked command below. Installing a remote source extension alone does not compile its TypeScript.

### From source / npm
```bash
git clone https://github.com/day7post/gh-radar.git
cd gh-radar
npm ci && npm run build
npm link
```

Authentication is resolved automatically from `GH_TOKEN` / `GITHUB_TOKEN` or your active `gh auth login` session. The disk cache is isolated by credential, but contains API response bodies (including private repository data when permitted). Use `--no-cache` for sensitive sessions and `gh-radar cache --clear` to remove older stored responses. Never share the cache directory.

---

## Usage

### 1. `inbox` — Prioritize & Triage Notifications
```bash
# Show unread notifications ranked by urgency, hiding Dependabot/Renovate noise
gh-radar inbox --unread --exclude-bots

# Filter to review requests and output Markdown
gh-radar inbox --reason review_requested --format markdown

# Preview marking noisy CI notifications as read
gh-radar inbox --reason ci_activity --mark-read --dry-run
```

### 2. `scan` — Cross-Repo & Org-Wide Radar
```bash
# Scan all your repos for unassigned open issues with >= 10 reactions
gh-radar scan --mine --kind issue --unassigned --min-reactions 10

# Scan an org for stale PRs untouched for 14+ days
gh-radar scan --org vercel --kind pr --stale-days 14 --limit 20

# Scan specific repos sorted by reactions
gh-radar scan --repos cli/cli,microsoft/vscode --kind issue --min-reactions 100 --sort reactions
```

### 3. `mine` — Surface Top-Voted Workarounds on Long Issues
```bash
# Find the highest-voted code workarounds on a 400+ comment issue
gh-radar mine keybase/keybase-issues#2798 --top 5 --code-only

# Works with full GitHub URLs too
gh-radar mine https://github.com/microsoft/vscode/issues/519 --top 5 --format markdown
```

### 4. `doctor` & `cache`
```bash
gh-radar doctor          # Check auth source, rate limit budget, and cache size
gh-radar cache --clear   # Purge local ETag cache (~/.cache/gh-radar)
```

---

## Performance & Engineering Audits

- **Zero runtime dependencies**: Built purely on Node.js (`>=20`) standard library (`fetch`, `node:util`, `node:crypto`, `node:fs`).
- **ETag Conditional Caching + Parallel Pagination**:
  - `20 pages @ 20ms RTT` sequential uncached: `507.0 ms`
  - Concurrent cold (`c=8`): `120.3 ms` (**4.2x faster**)
  - Warm ETag `304` cache (`c=8`): `3.2 ms` (**157.4x faster**, 0 rate-limit cost)
- **Single-pass O(N) Scoring**: Ranks 20,000 notifications/issues/comments in `12–28 ms`.
- **Verified Invariants**:
  - Tokens (`ghp_`, `gho_`, `github_pat_`, etc.) are automatically redacted from all error messages.
  - `304 Not Modified` responses preserve cached `Link` pagination headers so multi-page results are never truncated.
  - `mapConcurrent` strictly bounds active requests (`<= concurrency`) while preserving deterministic output order.
  - Property-based tests (`node --test`) verify round-trip target parsing, filter soundness, monotonic score ordering, and token redaction across randomized inputs.

---

## Development

```bash
npm run lint    # Type-check with strict TypeScript
npm test        # Build + run unit, property-based, and integration tests
npm run bench   # Run pagination/cache and scoring throughput benchmarks
```

## License

MIT
