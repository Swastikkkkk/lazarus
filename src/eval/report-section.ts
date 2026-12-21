/**
 * The Future AGI section of the morning report.
 *
 * One set of rows, two renderings: a small HTML section for the chart and a
 * Markdown section for the report. Every text cell is escaped, so a check
 * name, metric or reason can never break the markup it sits in.
 */

import type { CloudCheckResult, EvalSummary, LocalCheckResult } from "./futureagi.js";

/** One rendered check row: name, metric, score cell and outcome cell. */
interface EvalRow {
  name: string;
  metric: string;
  score: string;
  outcome: string;
}

/** Escapes text for HTML. */
function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Escapes text for a Markdown table cell: pipes and newlines would break the row. */
function escapeMarkdownCell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
}

/** The score cell: two decimals, or "not scored" when nothing was scored. */
function scoreCell(score: number | null): string {
  return score === null ? "not scored" : score.toFixed(2);
}

/** The outcome cell of a local check: passed or failed. */
function localOutcome(result: LocalCheckResult): string {
  return result.passed ? "passed" : "failed";
}

/** The outcome cell of a cloud check: its reason, or a fallback when the SDK gave neither. */
function cloudOutcome(result: CloudCheckResult): string {
  if (result.reason !== "") {
    return result.reason;
  }
  return result.score === null ? "not scored" : "scored";
}

/** One row per check, local first then cloud, the order summarize sees them. */
function evalRows(local: readonly LocalCheckResult[], cloud: readonly CloudCheckResult[]): EvalRow[] {
  return [
    ...local.map((result) => ({
      name: result.name,
      metric: result.metric,
      score: scoreCell(result.score),
      outcome: localOutcome(result),
    })),
    ...cloud.map((result) => ({
      name: result.name,
      metric: result.metric,
      score: scoreCell(result.score),
      outcome: cloudOutcome(result),
    })),
  ];
}

/**
 * The HTML section: id "futureagi", the heading, the summary line and one
 * table row per check (name, metric, score or "not scored", passed or
 * reason). All text is HTML-escaped.
 */
export function evalSectionHtml(
  summary: EvalSummary,
  local: readonly LocalCheckResult[],
  cloud: readonly CloudCheckResult[],
): string {
  const lines = [
    '<section id="futureagi">',
    "<h2>Checked by Future AGI</h2>",
    `<p>${escapeHtml(summary.text)}</p>`,
    "<table>",
    "<tr><th>Check</th><th>Metric</th><th>Score</th><th>Result</th></tr>",
  ];
  for (const row of evalRows(local, cloud)) {
    lines.push(
      `<tr><td>${escapeHtml(row.name)}</td><td>${escapeHtml(row.metric)}</td><td>${escapeHtml(row.score)}</td><td>${escapeHtml(row.outcome)}</td></tr>`,
    );
  }
  lines.push("</table>", "</section>");
  return lines.join("\n");
}

/** The Markdown section with the same rows, ready to append to the report. */
export function evalSectionMarkdown(
  summary: EvalSummary,
  local: readonly LocalCheckResult[],
  cloud: readonly CloudCheckResult[],
): string {
  const lines = [
    "## Checked by Future AGI",
    "",
    escapeMarkdownCell(summary.text),
    "",
    "| Check | Metric | Score | Result |",
    "| --- | --- | --- | --- |",
  ];
  for (const row of evalRows(local, cloud)) {
    lines.push(
      `| ${escapeMarkdownCell(row.name)} | ${escapeMarkdownCell(row.metric)} | ${escapeMarkdownCell(row.score)} | ${escapeMarkdownCell(row.outcome)} |`,
    );
  }
  return lines.join("\n");
}

/**
 * Puts the section right before the closing </main> if the page has one,
 * else right before </body>, else at the end.
 */
export function insertEvalSection(html: string, section: string): string {
  const main = html.lastIndexOf("</main>");
  if (main !== -1) {
    return `${html.slice(0, main)}${section}\n${html.slice(main)}`;
  }
  const body = html.lastIndexOf("</body>");
  if (body !== -1) {
    return `${html.slice(0, body)}${section}\n${html.slice(body)}`;
  }
  return `${html}\n${section}`;
}
