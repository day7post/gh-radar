import { createHash } from "node:crypto";
import { redactToken } from "./auth.js";
import { DiskCache } from "./cache.js";
import type { RateLimitInfo } from "./types.js";

export interface ClientOptions {
  token?: string | null;
  baseUrl?: string;
  cache?: DiskCache;
  concurrency?: number;
  fetchImpl?: typeof fetch;
}

export interface ApiResult<T> {
  data: T;
  fromCache: boolean;
  rateLimit: RateLimitInfo | null;
}

/** Runs an async mapper over items with bounded worker concurrency, preserving order. */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const limit = Math.max(1, Math.floor(concurrency));
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (true) {
      const idx = nextIndex++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx] as T, idx);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

/** Parses GitHub's `Link` header to extract the highest `page` number for `rel="last"`. */
export function parseLastPage(linkHeader: string | null): number {
  if (!linkHeader) return 1;
  const match = linkHeader.match(/<[^>]*[?&]page=(\d+)[^>]*>;\s*rel="last"/i);
  if (!match?.[1]) return 1;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function parseRateLimit(headers: Headers): RateLimitInfo | null {
  const limit = Number.parseInt(headers.get("x-ratelimit-limit") ?? "", 10);
  const remaining = Number.parseInt(headers.get("x-ratelimit-remaining") ?? "", 10);
  const reset = Number.parseInt(headers.get("x-ratelimit-reset") ?? "", 10);
  if (!Number.isFinite(limit) || !Number.isFinite(remaining) || !Number.isFinite(reset)) {
    return null;
  }
  return { limit, remaining, resetAt: reset * 1000 };
}

export class GitHubClient {
  readonly baseUrl: string;
  readonly cache: DiskCache;
  readonly concurrency: number;
  private readonly token: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheScope: string;
  lastRateLimit: RateLimitInfo | null = null;

  constructor(options: ClientOptions = {}) {
    this.token = options.token ?? null;
    this.cacheScope = this.token ? createHash("sha256").update(this.token).digest("hex") : "anonymous";
    this.baseUrl = (options.baseUrl ?? "https://api.github.com").replace(/\/+$/, "");
    this.cache = options.cache ?? new DiskCache();
    this.concurrency = Math.max(1, Math.min(16, options.concurrency ?? 6));
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private buildUrl(pathOrUrl: string): string {
    if (pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")) {
      const url = new URL(pathOrUrl);
      if (url.origin !== new URL(this.baseUrl).origin || url.username || url.password) {
        throw new Error("GitHub API request must target the configured origin.");
      }
      return url.href;
    }
    return `${this.baseUrl}${pathOrUrl.startsWith("/") ? "" : "/"}${pathOrUrl}`;
  }

  private headers(etag?: string | null): Record<string, string> {
    const h: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "gh-radar/1.0.0",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (this.token) {
      h["Authorization"] = `Bearer ${this.token}`;
    }
    if (etag) {
      h["If-None-Match"] = etag;
    }
    return h;
  }

  async request<T>(
    method: "GET" | "PATCH" | "PUT" | "DELETE",
    pathOrUrl: string,
    body?: unknown
  ): Promise<{ status: number; data: T; headers: Headers; link: string | null; fromCache: boolean }> {
    const url = this.buildUrl(pathOrUrl);
    // An ETag is not an authentication identity; never reuse responses across tokens.
    const cacheKey = `v2:${this.cacheScope}:${url}`;
    const cached = method === "GET" ? this.cache.get<T>(cacheKey) : null;
    const reqHeaders = this.headers(cached?.etag);
    if (body !== undefined) {
      reqHeaders["Content-Type"] = "application/json";
    }

    const res = await this.fetchImpl(url, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const rl = parseRateLimit(res.headers);
    if (rl) this.lastRateLimit = rl;

    if (res.status === 304 && cached) {
      return {
        status: 304,
        data: cached.data,
        headers: res.headers,
        link: res.headers.get("link") ?? cached.link ?? null,
        fromCache: true,
      };
    }

    if (!res.ok) {
      const rawText = await res.text().catch(() => "");
      const safeMsg = redactToken(rawText || res.statusText, this.token);
      if (res.status === 403 && rl?.remaining === 0) {
        const mins = Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 60000));
        throw new Error(`GitHub API rate limit exceeded (resets in ~${mins}m). Set GH_TOKEN or run \`gh auth login\`.`);
      }
      throw new Error(`GitHub API ${res.status} on ${method} ${pathOrUrl}: ${safeMsg.slice(0, 300)}`);
    }

    if (res.status === 204 || res.status === 205) {
      return { status: res.status, data: undefined as T, headers: res.headers, link: null, fromCache: false };
    }

    const link = res.headers.get("link");
    const data = (await res.json()) as T;
    if (method === "GET") {
      this.cache.set(cacheKey, res.headers.get("etag"), data, link);
    }
    return { status: res.status, data, headers: res.headers, link, fromCache: false };
  }

  /** Fetches all pages of a GitHub array endpoint concurrently after discovering `rel="last"`. */
  async getAllPages<T>(path: string, maxPages = 10): Promise<{ items: T[]; cacheHits: number }> {
    const sep = path.includes("?") ? "&" : "?";
    const firstUrl = `${path}${sep}per_page=100&page=1`;
    const first = await this.request<T[]>("GET", firstUrl);
    let cacheHits = first.fromCache ? 1 : 0;

    const lastPage = Math.min(maxPages, parseLastPage(first.link));
    if (lastPage <= 1) {
      return { items: first.data, cacheHits };
    }

    const pageNumbers = Array.from({ length: lastPage - 1 }, (_, i) => i + 2);
    const rest = await mapConcurrent(pageNumbers, this.concurrency, async (page) => {
      const res = await this.request<T[]>("GET", `${path}${sep}per_page=100&page=${page}`);
      if (res.fromCache) cacheHits++;
      return res.data;
    });

    const items: T[] = [...first.data];
    for (const pageItems of rest) {
      for (const item of pageItems) items.push(item);
    }
    return { items, cacheHits };
  }
}
