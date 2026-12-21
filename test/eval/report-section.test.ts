/**
 * Tests for the Future AGI report section: the HTML section escapes every
 * text, the rows carry one line per check, and the insertion point prefers
 * </main> over </body>. Fixed results only, no network.
 */

import { describe, expect, it } from "vitest";

import type { CloudCheckResult, EvalSummary, LocalCheckResult } from "../../src/eval/futureagi.js";
import { evalSectionHtml, evalSectionMarkdown, insertEvalSection } from "../../src/eval/report-section.js";

const summary: EvalSummary = {
  scored: 2,
  passed: 4,
  lowest: 0.88,
  text: 'Future AGI: handover grounded <b>0.92</b> & "facts" 0.88, 4 of 4 ticket checks passed',
};

const local: LocalCheckResult[] = [
  { name: "handover", metric: "length_less_than", score: 1, passed: true },
  { name: "ticket:J01", metric: "length_less_than", score: 0, passed: false },
];

const cloud: CloudCheckResult[] = [
  { name: "handover", metric: "Groundedness", score: 0.92, reason: 'grounded in "the log"' },
  { name: "handover", metric: "Factual Accuracy", score: null, reason: "not scored" },
];

describe("evalSectionHtml", () => {
  it("renders the section id, the heading and the escaped summary line", () => {
    const html = evalSectionHtml(summary, local, cloud);
    expect(html).toContain('<section id="futureagi">');
    expect(html).toContain("<h2>Checked by Future AGI</h2>");
    expect(html).toContain("&lt;b&gt;0.92&lt;/b&gt;");
    expect(html).not.toContain("<b>");
  });

  it("renders one row per check with score or not scored, passed or reason", () => {
    const html = evalSectionHtml(summary, local, cloud);
    const rows = html.split("\n").filter((line) => line.startsWith("<tr><td>"));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe("<tr><td>handover</td><td>length_less_than</td><td>1.00</td><td>passed</td></tr>");
    expect(rows[1]).toBe("<tr><td>ticket:J01</td><td>length_less_than</td><td>0.00</td><td>failed</td></tr>");
    expect(rows[2]).toContain("<td>0.92</td>");
    expect(rows[2]).toContain("<td>grounded in &quot;the log&quot;</td>");
    expect(rows[3]).toContain("<td>not scored</td><td>not scored</td>");
  });

  it("escapes every text cell of every row", () => {
    const html = evalSectionHtml(
      { ...summary, text: "<script>alert('x')</script>" },
      [{ name: "<img src=x onerror=alert(1)>", metric: "a & b", score: null, passed: false }],
      [{ name: "'quoted'", metric: "<metric>", score: null, reason: "line & <break>" }],
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<metric>");
    expect(html).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("a &amp; b");
    expect(html).toContain("&#39;quoted&#39;");
    expect(html).toContain("&lt;metric&gt;");
    expect(html).toContain("line &amp; &lt;break&gt;");
  });

  it("falls back when a cloud result carries neither reason nor score", () => {
    const withScore = evalSectionHtml(summary, [], [{ name: "handover", metric: "Groundedness", score: 0.5, reason: "" }]);
    expect(withScore).toContain("<td>0.50</td><td>scored</td>");
    const withoutScore = evalSectionHtml(summary, [], [{ name: "handover", metric: "Groundedness", score: null, reason: "" }]);
    expect(withoutScore).toContain("<td>not scored</td><td>not scored</td>");
  });
});

describe("evalSectionMarkdown", () => {
  it("carries the heading, the summary line and the same rows", () => {
    const markdown = evalSectionMarkdown(summary, local, cloud);
    expect(markdown.startsWith("## Checked by Future AGI")).toBe(true);
    expect(markdown).toContain(summary.text);
    expect(markdown).toContain("| handover | length_less_than | 1.00 | passed |");
    expect(markdown).toContain('| handover | Groundedness | 0.92 | grounded in "the log" |');
  });

  it("escapes pipes and newlines so one cell stays one row", () => {
    const markdown = evalSectionMarkdown(summary, [], [{ name: "handover", metric: "Groundedness", score: 0.5, reason: "a | b\nc" }]);
    expect(markdown).toContain("| handover | Groundedness | 0.50 | a \\| b c |");
  });
});

describe("insertEvalSection", () => {
  it("puts the section right before the closing </main>", () => {
    const result = insertEvalSection("<html><body><main><p>chart</p></main></body></html>", '<section id="futureagi"></section>');
    expect(result).toBe('<html><body><main><p>chart</p><section id="futureagi"></section>\n</main></body></html>');
  });

  it("falls back to right before </body> when the page has no main", () => {
    const result = insertEvalSection("<html><body><p>chart</p></body></html>", "<section></section>");
    expect(result).toBe("<html><body><p>chart</p><section></section>\n</body></html>");
  });

  it("appends the section when the page has neither tag", () => {
    expect(insertEvalSection("<p>plain</p>", "<section></section>")).toBe("<p>plain</p>\n<section></section>");
  });
});
