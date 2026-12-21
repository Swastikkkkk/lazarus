import { describe, expect, it } from "vitest";
import { monitorSvg, monitorTiles, tracePath } from "../../src/nurse/monitor-svg.js";
import type { Beat, MonitorModel, Tile } from "../../src/nurse/monitor.js";

function beat(kind: Beat["kind"], offset: number, job?: string): Beat {
  return { at: "2025-01-01T00:00:00.000Z", offset, kind, job, label: job ?? kind };
}

function monitor(beats: Beat[], tiles: Tile[] = []): MonitorModel {
  return { startedAt: null, endedAt: null, beats, tiles };
}

describe("the ICU monitor's heartbeat SVG", () => {
  it("traces a flat baseline with no beats", () => {
    expect(tracePath([])).toBe("M 0 110 L 1000 110");
  });

  it("draws one spike to 25 per merged beat", () => {
    const path = tracePath([beat("merged", 0.3, "J01"), beat("merged", 0.7, "J02")]);
    expect(path).toContain("L 288 110 L 292 102 L 296 110 L 298 120 L 300 25 L 303 135 L 306 110 L 312 100 L 318 110");
    expect(path.match(/L [-\d.]+ 25\b/g)).toEqual(["L 300 25", "L 700 25"]);
    expect(path.startsWith("M 0 110")).toBe(true);
    expect(path.endsWith("L 1000 110")).toBe(true);
  });

  it("dips to 128 for needs_human and to 98 for no_safe_fix", () => {
    expect(tracePath([beat("needs_human", 0.5, "J03")])).toContain("L 494 110 L 500 128 L 506 110");
    expect(tracePath([beat("no_safe_fix", 0.5, "J04")])).toContain("L 494 110 L 500 98 L 506 110");
  });

  it("keeps two merged beats at the same offset 36 units apart", () => {
    const twoMerges = tracePath([beat("merged", 0.3, "J01"), beat("merged", 0.3, "J02")]);
    const xs = [...twoMerges.matchAll(/L ([-\d.]+) 25\b/g)].map((m) => Number(m[1]));
    expect(xs).toEqual([300, 336]);
    // A merged shape (right edge x+18) followed by a needs_human (left edge x-6):
    // the second shape's left edge still sits 6 units after the first shape's right edge.
    const mixed = tracePath([beat("merged", 0.3, "J01"), beat("needs_human", 0.3, "J02")]);
    expect(mixed).toContain("L 324 110 L 330 128 L 336 110");
  });

  it("never draws a shape backwards on night 6's beats", () => {
    // Night 6's seven job beats, in time order, at offsets that crowd three pairs.
    const path = tracePath([
      beat("needs_human", 0.05, "J01"),
      beat("merged", 0.07, "J02"),
      beat("no_safe_fix", 0.07, "J04"),
      beat("needs_human", 0.1, "J03"),
      beat("needs_human", 0.1, "J07"),
      beat("no_safe_fix", 0.17, "J05"),
      beat("merged", 0.17, "J06"),
    ]);
    const xs = [...path.matchAll(/[ML] ([-\d.]+) [-\d.]+/g)].map((m) => Number(m[1]));
    expect(xs.length).toBeGreaterThan(1);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
  });

  it("keeps a beat at offset 1 inside the 1000-unit viewBox", () => {
    // The merged shape's right edge (x+18) caps at 994, the dip's (x+6) too.
    const merged = tracePath([beat("merged", 1, "J99")]);
    expect(merged).toContain("L 976 25");
    const dip = tracePath([beat("no_safe_fix", 1, "J98")]);
    expect(dip).toContain("L 982 110 L 988 98 L 994 110");
    for (const path of [merged, dip]) {
      const xs = [...path.matchAll(/[ML] ([-\d.]+) [-\d.]+/g)].map((m) => Number(m[1]));
      expect(Math.max(...xs)).toBeLessThanOrEqual(1000);
    }
  });

  it("draws a handover as a dashed line and a label, never a shape", () => {
    const handover = beat("handover", 0.5);
    expect(tracePath([handover])).toBe("M 0 110 L 1000 110");
    const svg = monitorSvg(monitor([handover]));
    expect(svg).toContain('<line x1="500" y1="20" x2="500" y2="160" stroke="#5b6166" stroke-dasharray="4 4"/>');
    expect(svg).toContain('<text class="beat-label" x="500" y="172" fill="#9aa0a6" font-size="11" text-anchor="middle">handover</text>');
    expect(svg).toContain('d="M 0 110 L 1000 110"');
  });

  it("renders the svg shell and the trace path", () => {
    const svg = monitorSvg(monitor([]));
    expect(svg).toContain('<svg class="monitor-svg" viewBox="0 0 1000 180" preserveAspectRatio="none" width="100%" height="180">');
    expect(svg).toContain('<path class="trace" d="M 0 110 L 1000 110" fill="none" stroke="#8fd6a6" stroke-width="2"/>');
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("escapes a job id in the beat label", () => {
    const svg = monitorSvg(monitor([beat("merged", 0.3, "<b>")]));
    expect(svg).toContain(
      '<text class="beat-label" x="300" y="172" fill="#9aa0a6" font-size="11" text-anchor="middle">&lt;b&gt;</text>',
    );
    expect(svg).not.toContain("<b>");
  });

  it("falls back to the beat's label when it has no job id", () => {
    const svg = monitorSvg(monitor([{ at: "2025-01-01T00:00:00.000Z", offset: 0.4, kind: "merged", label: "fallback-id" }]));
    expect(svg).toContain(">fallback-id</text>");
  });
});

describe("the ICU monitor's vitals tiles", () => {
  it("renders label, value, change and trend per tile", () => {
    const html = monitorTiles(
      monitor([], [
        { key: "critical", label: "Critical warnings", value: "3", before: "4", after: "3", trend: "better" },
        { key: "merged", label: "Merged", value: "2" },
        { key: "total", label: "All warnings", value: "7", before: "7", after: "7" },
      ]),
    );
    expect(html).toBe(
      '<div class="monitor-tiles">' +
        '<div class="tile"><span class="tile-label">Critical warnings</span><span class="tile-value">3</span>' +
        '<span class="tile-change">before 4 after 3</span><span class="tile-trend tile-trend-better">better</span></div>' +
        '<div class="tile"><span class="tile-label">Merged</span><span class="tile-value">2</span></div>' +
        '<div class="tile"><span class="tile-label">All warnings</span><span class="tile-value">7</span>' +
        '<span class="tile-change">before 7 after 7</span></div>' +
        "</div>",
    );
  });

  it("escapes every tile text", () => {
    const html = monitorTiles(
      monitor([], [{ key: "x", label: "<i>germs</i>", value: "a&b", before: "<q>", after: "5" }]),
    );
    expect(html).toContain('<span class="tile-label">&lt;i&gt;germs&lt;/i&gt;</span>');
    expect(html).toContain('<span class="tile-value">a&amp;b</span>');
    expect(html).toContain("before &lt;q&gt; after 5");
    expect(html).not.toContain("<i>");
  });
});

describe("the monitor's palette", () => {
  it("never paints red", () => {
    const model = monitor(
      [beat("merged", 0.2, "J01"), beat("no_safe_fix", 0.4, "J02"), beat("needs_human", 0.6, "J03"), beat("handover", 0.8)],
      [
        { key: "critical", label: "Critical", value: "1", before: "2", after: "1", trend: "better" },
        { key: "high", label: "High", value: "2", before: "1", after: "2", trend: "worse" },
        { key: "total", label: "Total", value: "3", before: "3", after: "3", trend: "same" },
      ],
    );
    const all = [tracePath(model.beats), monitorSvg(model), monitorTiles(model)].join("\n").toLowerCase();
    expect(all).not.toContain("#f00");
    expect(all).not.toContain("#ff0000");
    expect(all).not.toContain("red");
  });
});
