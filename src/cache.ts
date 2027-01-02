import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CacheEntry } from "./types.js";

export interface CacheStats {
  dir: string;
  entries: number;
  bytes: number;
}

/** Lightweight ETag + JSON disk cache for GitHub API responses. */
export class DiskCache {
  readonly dir: string;
  private readonly enabled: boolean;

  constructor(dir?: string, enabled = true) {
    this.dir = dir ?? join(homedir(), ".cache", "gh-radar");
    this.enabled = enabled;
  }

  private keyPath(key: string): string {
    const hash = createHash("sha256").update(key).digest("hex");
    return join(this.dir, `${hash}.json`);
  }

  get<T>(key: string): CacheEntry<T> | null {
    if (!this.enabled) return null;
    try {
      const raw = readFileSync(this.keyPath(key), "utf8");
      const parsed = JSON.parse(raw) as CacheEntry<T>;
      if (parsed && typeof parsed === "object" && "data" in parsed) {
        return parsed;
      }
      return null;
    } catch {
      return null;
    }
  }

  set<T>(key: string, etag: string | null, data: T, link: string | null = null): void {
    if (!this.enabled) return;
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const entry: CacheEntry<T> = { etag, link, storedAt: Date.now(), data };
      writeFileSync(this.keyPath(key), JSON.stringify(entry), { encoding: "utf8", mode: 0o600 });
    } catch {
      // Cache write failure is non-fatal
    }
  }

  stats(): CacheStats {
    try {
      const files = readdirSync(this.dir);
      let bytes = 0;
      let entries = 0;
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        entries++;
        bytes += statSync(join(this.dir, f)).size;
      }
      return { dir: this.dir, entries, bytes };
    } catch {
      return { dir: this.dir, entries: 0, bytes: 0 };
    }
  }

  clear(): number {
    try {
      const files = readdirSync(this.dir).filter((f) => f.endsWith(".json"));
      for (const f of files) {
        rmSync(join(this.dir, f), { force: true });
      }
      return files.length;
    } catch {
      return 0;
    }
  }
}
