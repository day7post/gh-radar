import type { OutputFormat, RadarItem, RankedComment, RankedNotification } from "./types.js";

const useColor = (): boolean => Boolean(process.stdout.isTTY && !process.env["NO_COLOR"]);

function c(code: string, text: string): string {
  return useColor() ? `\x1b[${code}m${text}\x1b[0m` : text;
}

function pad(text: string, width: number): string {
  if (text.length >= width) return width <= 1 ? text.slice(0, width) : `${text.slice(0, width - 1)}…`;
  return text + " ".repeat(width - text.length);
}

function mdEscape(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function renderTable(headers: string[], widths: number[], rows: string[][]): string {
  const headerLine = headers.map((h, i) => c("1;36", pad(h, widths[i] ?? 12))).join("  ");
  const sepLine = widths.map((w) => "-".repeat(w)).join("  ");
  const body = rows.map((row) => row.map((cell, i) => pad(cell, widths[i] ?? 12)).join("  "));
  return [headerLine, sepLine, ...body].join("\n");
}

function renderMarkdown(headers: string[], rows: string[][]): string {
  const head = `| ${headers.join(" | ")} |`;
  const sep = `| ${headers.map(() => "---").join(" | ")} |`;
  const body = rows.map((r) => `| ${r.map(mdEscape).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

export function formatNotifications(items: readonly RankedNotification[], format: OutputFormat): string {
  if (format === "json") return JSON.stringify(items, null, 2);
  if (items.length === 0) return "No matching notifications.";

  const headers = ["SCORE", "REASON", "REPO", "TITLE", "AGE(h)", "URL"];
  const rows = items.map((n) => [
    String(n.priorityScore),
    n.unread ? `*${n.reason}` : n.reason,
    n.repo,
    n.title,
    String(n.ageHours),
    n.webUrl,
  ]);
  if (format === "markdown") return renderMarkdown(headers, rows);
  return renderTable(headers, [6, 17, 26, 44, 7, 45], rows);
}

export function formatRadarItems(items: readonly RadarItem[], format: OutputFormat): string {
  if (format === "json") return JSON.stringify(items, null, 2);
  if (items.length === 0) return "No matching issues or pull requests.";

  const headers = ["SCORE", "TYPE", "REPO#NUM", "REACT", "CMTS", "STALE", "TITLE", "URL"];
  const rows = items.map((it) => [
    String(it.priorityScore),
    it.kind.toUpperCase(),
    `${it.repo}#${it.number}`,
    String(it.reactions),
    String(it.comments),
    `${it.staleDays}d`,
    it.title,
    it.url,
  ]);
  if (format === "markdown") return renderMarkdown(headers, rows);
  return renderTable(headers, [6, 5, 28, 5, 4, 6, 40, 44], rows);
}

export function formatRankedComments(
  items: readonly RankedComment[],
  format: OutputFormat,
  issueTitle?: string
): string {
  if (format === "json") return JSON.stringify({ issueTitle, comments: items }, null, 2);
  if (items.length === 0) return "No matching comments found.";

  if (format === "markdown") {
    const headers = ["SCORE", "+1", "HEART", "ROCKET", "AUTHOR", "ROLE", "EXCERPT", "URL"];
    const rows = items.map((cm) => [
      String(cm.score),
      String(cm.plusOne),
      String(cm.heart),
      String(cm.rocket),
      `@${cm.author}`,
      cm.association || "NONE",
      cm.excerpt,
      cm.url,
    ]);
    const prefix = issueTitle ? `### Top Workarounds / Comments: ${issueTitle}\n\n` : "";
    return prefix + renderMarkdown(headers, rows);
  }

  const lines: string[] = [];
  if (issueTitle) {
    lines.push(c("1;36", `Issue: ${issueTitle}`));
    lines.push("");
  }
  items.forEach((cm, idx) => {
    const badge = cm.association && cm.association !== "NONE" ? ` [${cm.association}]` : "";
    const codeTag = cm.hasCodeBlock ? c("33", " [code]") : "";
    const stats = c(
      "32",
      `score=${cm.score} (+1:${cm.plusOne} ❤️:${cm.heart} 🚀:${cm.rocket} 🎉:${cm.hooray}${cm.minusOne ? ` -1:${cm.minusOne}` : ""})`
    );
    lines.push(`${c("1", `#${idx + 1}`)} @${cm.author}${badge}${codeTag} — ${stats}`);
    lines.push(`   ${cm.excerpt}`);
    lines.push(`   ${c("2", cm.url)}`);
  });
  return lines.join("\n");
}
