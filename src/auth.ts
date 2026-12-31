import { execFileSync } from "node:child_process";

/** Redacts GitHub tokens from any string before printing or logging. */
export function redactToken(text: string, token?: string | null): string {
  let out = text.replace(/\b(gh[opusr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/g, "[REDACTED_TOKEN]");
  if (token && token.length >= 8) {
    out = out.split(token).join("[REDACTED_TOKEN]");
  }
  return out;
}

/** Resolves a GitHub token from env vars or `gh auth token`. */
export function resolveGitHubToken(): { token: string | null; source: "env" | "gh-cli" | "none" } {
  const envToken = process.env["GH_TOKEN"]?.trim() || process.env["GITHUB_TOKEN"]?.trim();
  if (envToken) {
    return { token: envToken, source: "env" };
  }
  try {
    const out = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim();
    if (out) {
      return { token: out, source: "gh-cli" };
    }
  } catch {
    // gh CLI not installed or not authenticated; fall back to unauthenticated public API
  }
  return { token: null, source: "none" };
}
