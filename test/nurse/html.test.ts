import { describe, expect, it } from "vitest";
import { buildMorningModel } from "../../src/nurse/chart.js";
import { renderChartHtml } from "../../src/nurse/html.js";
import { parseNightEvents } from "../../src/nurse/events.js";
import { nightJsonl, nurseEnv } from "./fixtures.js";

const ENV = nurseEnv();

function chartHtml(title: string): string {
  const model = buildMorningModel({
    events: parseNightEvents(nightJsonl({ scriptTitle: title })),
    checkpointRecords: [],
    sessionIds: new Map([["J01", "sess-1J01-retry"]]),
    env: ENV,
    jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
    runStamp: "2026-12-19T21-04-11Z",
  });
  return renderChartHtml(model);
}

describe("the patient chart HTML", () => {
  it("escapes a job title carrying <script> instead of rendering it", () => {
    const html = chartHtml('Replace <script>alert("x")</script> tough-cookie');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<script");
  });

  it("escapes the commit message built from that same title", () => {
    const html = chartHtml('Replace <script>alert("x")</script> tough-cookie');
    expect(html).toContain(
      "merge job J01: Replace &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; tough-cookie (gate passed)",
    );
  });

  it("escapes rejection reasons in the complications list", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).toContain("coverage 55% is below 80%");
  });

  it("carries no script tags, external stylesheets, imports or network assets", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<link");
    expect(html).not.toContain("@import");
    expect(html).not.toContain("url(http");
    expect(html).toContain("<style>");
    // Proof links stay: they are links, not loaded assets.
    expect(html).toContain("https://sonarcloud.io/dashboard");
  });

  it("styles itself with the system font stack and a neutral palette", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).toContain('-apple-system, "Segoe UI", Poppins, sans-serif');
    expect(html).not.toMatch(/gradient/i);
  });

  it("opens with the patient header block and admission details", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).toContain("<h1>request</h1>");
    expect(html).toContain("Admitted");
    expect(html).toContain("Discharged");
    expect(html).toContain("Hours on shift");
    expect(html).toContain("Restarts survived");
  });

  it("shows the vitals as a before/after table with change arrows", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).toContain("<th>Before</th>");
    expect(html).toContain("<th>After</th>");
    expect(html).toContain("<th>Change</th>");
    expect(html).toContain("↑");
    expect(html).toContain("↓");
    expect(html).toContain("12%");
    expect(html).toContain("91%");
  });

  it("links every number it can prove: log counts to the log file, Sonar numbers to Sonar", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).toContain('<a href="../../runs/2026-12-19T21-04-11Z.jsonl">2</a>'); // restarts
    expect(html).toContain('<a href="https://sonarcloud.io/dashboard?id=Swastikkkkk_request">91%</a>');
    expect(html).toContain(
      '<a href="https://github.com/Swastikkkkk/request/commit/5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90">5f1a2b3c4d</a>',
    );
  });

  it("shows the timeline, treatment log and complications as chart sections", () => {
    const html = chartHtml("Replace tough-cookie 2.x");
    expect(html).toContain("Timeline");
    expect(html).toContain("Treatment log");
    expect(html).toContain("Complications");
    expect(html).toContain("sess-1J01-retry");
    expect(html).toContain("Tirion timed out after 5400s");
  });
});
