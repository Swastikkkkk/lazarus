import { describe, expect, it } from "vitest";
import { buildMonitor, type MonitorInput } from "../../src/nurse/monitor.js";
import { buildMorningModel } from "../../src/nurse/chart.js";
import { parseNightEvents, type NightEvent } from "../../src/nurse/events.js";
import { line, NIGHT_START, nurseEnv } from "./fixtures.js";

function t(offsetSeconds: number): string {
  return new Date(Date.parse(NIGHT_START) + offsetSeconds * 1000).toISOString();
}

function events(...jsonlLines: string[]): NightEvent[] {
  return parseNightEvents(jsonlLines.join("\n"));
}

/** A triage.vitals detail carrying only the audit counts the monitor reads. */
function vitalsWith(counts: { low: number; moderate: number; high: number; critical: number }): Record<string, unknown> {
  return { audit: { counts: { info: 0, ...counts } } };
}

/** Night 6's shape: measure, work, two merges, two honest refusals, three jobs for a person, one handover, measure again. */
function nightSixEvents(): NightEvent[] {
  return events(
    line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
    line(t(1), "triage", "triage.vitals", { job: "triage", detail: vitalsWith({ low: 4, moderate: 20, high: 0, critical: 0 }) }),
    line(t(2), "night", "job.needs_human", { job: "J01", detail: { attempts: 2, reasons: ["tests failed: 3 failed"] } }),
    line(t(3), "merge", "job.merged", { job: "J02", detail: { jobId: "J02", commitSha: "1111111111111111111111111111111111111111", status: "merged" } }),
    line(t(4), "night", "job.no_safe_fix", { job: "J04", detail: { reason: "no safe fix: javascript:S4790" } }),
    line(t(5), "night", "job.needs_human", { job: "J03", detail: { attempts: 2, reasons: ["coverage 55% is below 80%"] } }),
    line(t(6), "night", "job.needs_human", { job: "J07", detail: { attempts: 3, reasons: ["the gate kept failing"] } }),
    line(t(7), "night", "job.no_safe_fix", { job: "J05", detail: { reason: "no safe fix: prototype pollution in form-data" } }),
    line(t(8), "night", "night.resumed", { detail: { message: "resumed at job 3 of 60, 5 steps skipped" } }),
    line(t(9), "merge", "job.merged", { job: "J06", detail: { jobId: "J06", commitSha: "2222222222222222222222222222222222222222", status: "merged" } }),
    line(t(10), "triage", "triage.vitals", { job: "triage", detail: vitalsWith({ low: 4, moderate: 17, high: 0, critical: 0 }) }),
    line(t(11), "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS" } }),
  );
}

const NIGHT_SIX: MonitorInput = { admittedAt: t(0), dischargedAt: t(11), hoursOnShift: 6.2, restarts: 1 };

describe("the ICU monitor's numbers", () => {
  it("gives one beat per merge, refusal, last needs-human and handover, in time order", () => {
    const monitor = buildMonitor(nightSixEvents(), NIGHT_SIX);
    expect(monitor.beats.map((beat) => [beat.kind, beat.label])).toEqual([
      ["needs_human", "J01"],
      ["merged", "J02"],
      ["no_safe_fix", "J04"],
      ["needs_human", "J03"],
      ["needs_human", "J07"],
      ["no_safe_fix", "J05"],
      ["handover", "handover"],
      ["merged", "J06"],
    ]);
    expect(monitor.beats.filter((beat) => beat.kind === "merged")).toHaveLength(2);
    expect(monitor.beats.filter((beat) => beat.kind === "no_safe_fix")).toHaveLength(2);
    expect(monitor.beats.filter((beat) => beat.kind === "needs_human")).toHaveLength(3);
    expect(monitor.beats.filter((beat) => beat.kind === "handover")).toHaveLength(1);
    expect(monitor.beats.find((beat) => beat.kind === "handover")?.job).toBeUndefined();

    const times = monitor.beats.map((beat) => Date.parse(beat.at));
    expect([...times].sort((left, right) => left - right)).toEqual(times);
    for (const beat of monitor.beats) {
      expect(beat.offset).toBeGreaterThanOrEqual(0);
      expect(beat.offset).toBeLessThanOrEqual(1);
    }
    expect(monitor.beats[0]?.offset).toBeCloseTo(2 / 11);
    expect(monitor.beats.at(-1)?.offset).toBeCloseTo(9 / 11);
  });

  it("reads the warning tiles from the first and last triage.vitals and counts the beats", () => {
    const monitor = buildMonitor(nightSixEvents(), NIGHT_SIX);
    expect(monitor.tiles.map((tile) => tile.key)).toEqual([
      "critical",
      "high",
      "total",
      "merged",
      "no_safe_fix",
      "needs_human",
      "hours",
      "handovers",
    ]);
    const tileOf = (key: string) => monitor.tiles.find((tile) => tile.key === key);
    expect(tileOf("critical")).toMatchObject({ label: "Critical warnings", before: "0", after: "0", value: "0", trend: "same" });
    expect(tileOf("high")).toMatchObject({ label: "High warnings", before: "0", after: "0", value: "0", trend: "same" });
    expect(tileOf("total")).toMatchObject({ label: "All warnings", before: "24", after: "21", value: "21", trend: "better" });
    expect(tileOf("merged")).toMatchObject({ label: "Merged", value: "2" });
    expect(tileOf("no_safe_fix")).toMatchObject({ label: "No safe fix", value: "2" });
    expect(tileOf("needs_human")).toMatchObject({ label: "Needs a person", value: "3" });
    expect(tileOf("hours")).toMatchObject({ label: "Hours on shift", value: "6.2" });
    expect(tileOf("handovers")).toMatchObject({ label: "Shift handovers", value: "1" });
    expect(tileOf("merged")?.before).toBeUndefined();
    expect(tileOf("merged")?.after).toBeUndefined();
    expect(tileOf("merged")?.trend).toBeUndefined();
    expect(monitor.startedAt).toBe(t(0));
    expect(monitor.endedAt).toBe(t(11));
  });

  it("marks warning counts that rose as worse", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "triage", "triage.vitals", { job: "triage", detail: vitalsWith({ low: 1, moderate: 2, high: 0, critical: 0 }) }),
        line(t(2), "triage", "triage.vitals", { job: "triage", detail: vitalsWith({ low: 3, moderate: 2, high: 0, critical: 0 }) }),
      ),
      { admittedAt: t(0), dischargedAt: t(2), hoursOnShift: null, restarts: 0 },
    );
    expect(monitor.tiles.find((tile) => tile.key === "total")).toMatchObject({ before: "3", after: "5", value: "5", trend: "worse" });
  });

  it("shows the one measurement of a night that measured once", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "triage", "triage.vitals", { job: "triage", detail: vitalsWith({ low: 2, moderate: 3, high: 1, critical: 0 }) }),
      ),
      { admittedAt: t(0), dischargedAt: null, hoursOnShift: null, restarts: 0 },
    );
    expect(monitor.tiles.find((tile) => tile.key === "total")).toMatchObject({ before: "6", after: "6", value: "6", trend: "same" });
  });

  it("keeps only a job's last needs-human beat, and none once the job merged later", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "night", "job.needs_human", { job: "J01", detail: { attempts: 1, reasons: ["tests failed"] } }),
        line(t(2), "night", "job.needs_human", { job: "J01", detail: { attempts: 2, reasons: ["tests failed again"] } }),
        line(t(3), "merge", "job.merged", { job: "J01", detail: { jobId: "J01", commitSha: "3333333333333333333333333333333333333333" } }),
        line(t(4), "night", "job.needs_human", { job: "J02", detail: { attempts: 1, reasons: ["the gate kept failing"] } }),
        line(t(5), "night", "job.needs_human", { job: "J02", detail: { attempts: 2, reasons: ["the gate failed once more"] } }),
      ),
      { admittedAt: t(0), dischargedAt: t(5), hoursOnShift: null, restarts: 0 },
    );
    expect(monitor.beats.map((beat) => ({ at: beat.at, kind: beat.kind, job: beat.job, label: beat.label }))).toEqual([
      { at: t(3), kind: "merged", job: "J01", label: "J01" },
      { at: t(5), kind: "needs_human", job: "J02", label: "J02" },
    ]);
    expect(monitor.beats[0]?.offset).toBeCloseTo(0.6);
    expect(monitor.beats[1]?.offset).toBeCloseTo(1);
  });

  it("keeps a needs-human beat when the job's merge happened before it", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "merge", "job.merged", { job: "J03", detail: { jobId: "J03", commitSha: "4444444444444444444444444444444444444444" } }),
        line(t(2), "night", "job.needs_human", { job: "J03", detail: { attempts: 1, reasons: ["a later finding on the same package"] } }),
      ),
      { admittedAt: t(0), dischargedAt: t(2), hoursOnShift: null, restarts: 0 },
    );
    expect(monitor.beats.map((beat) => beat.kind)).toEqual(["merged", "needs_human"]);
  });

  it("shows unknown warning tiles when the night has no triage.vitals", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "merge", "job.merged", { job: "J01", detail: { jobId: "J01", commitSha: "5555555555555555555555555555555555555555" } }),
        line(t(2), "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS" } }),
      ),
      { admittedAt: t(0), dischargedAt: t(2), hoursOnShift: null, restarts: 0 },
    );
    for (const key of ["critical", "high", "total"]) {
      const tile = monitor.tiles.find((entry) => entry.key === key);
      expect(tile).toMatchObject({ value: "unknown", before: "unknown", after: "unknown" });
      expect(tile?.trend).toBeUndefined();
    }
    expect(monitor.tiles.find((tile) => tile.key === "merged")?.value).toBe("1");
  });

  it("clamps every offset to 0..1 when the night has no end", () => {
    const monitor = buildMonitor(nightSixEvents(), {
      admittedAt: t(0),
      dischargedAt: null,
      hoursOnShift: null,
      restarts: 1,
    });
    expect(monitor.beats).toHaveLength(8);
    for (const beat of monitor.beats) {
      expect(beat.offset).toBe(0);
    }
  });

  it("clamps beats outside the window to its ends", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(-2), "merge", "job.merged", { job: "J01", detail: { jobId: "J01" } }),
        line(t(4), "night", "job.needs_human", { job: "J02", detail: { attempts: 1, reasons: ["tests failed"] } }),
        line(t(12), "night", "night.resumed", { detail: { message: "resumed" } }),
      ),
      { admittedAt: t(0), dischargedAt: t(10), hoursOnShift: null, restarts: 1 },
    );
    expect(monitor.beats.map((beat) => beat.offset)).toEqual([0, 0.4, 1]);
  });

  it("gives zero offsets when the window cannot be read", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "merge", "job.merged", { job: "J01", detail: { jobId: "J01" } }),
        line(t(2), "night", "night.resumed", { detail: { message: "resumed" } }),
      ),
      { admittedAt: "not-a-time", dischargedAt: t(5), hoursOnShift: null, restarts: 1 },
    );
    expect(monitor.beats.map((beat) => beat.offset)).toEqual([0, 0]);
  });

  it("never throws on missing or malformed fields, and shows them as unknown", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "triage", "triage.vitals", { job: "triage", detail: vitalsWith({ low: 4, moderate: 20, high: 0, critical: 0 }) }),
        // No job field, but the detail names the job.
        line(t(2), "merge", "job.merged", { detail: { jobId: "J08", commitSha: "6666666666666666666666666666666666666666" } }),
        // No job anywhere: no beat can label it.
        line(t(3), "night", "job.no_safe_fix", { detail: { reason: "no safe fix: nothing" } }),
        // The last vitals is malformed: counts unreadable after the night.
        line(t(4), "triage", "triage.vitals", { job: "triage", detail: { audit: { counts: { low: "four", moderate: 17 } } } }),
        line(t(5), "night", "night.resumed", { detail: { message: "resumed" } }),
      ),
      { admittedAt: t(0), dischargedAt: t(5), hoursOnShift: NaN, restarts: NaN },
    );
    expect(monitor.beats.map((beat) => beat.kind)).toEqual(["merged", "handover"]);
    expect(monitor.beats[0]?.label).toBe("J08");
    expect(monitor.tiles.find((tile) => tile.key === "total")).toMatchObject({ before: "24", after: "unknown", value: "24" });
    expect(monitor.tiles.find((tile) => tile.key === "total")?.trend).toBeUndefined();
    expect(monitor.tiles.find((tile) => tile.key === "critical")).toMatchObject({ before: "0", after: "unknown", value: "0" });
    expect(monitor.tiles.find((tile) => tile.key === "hours")?.value).toBe("unknown");
    expect(monitor.tiles.find((tile) => tile.key === "handovers")?.value).toBe("unknown");
  });

  it("reads a vitals event without a usable detail object as unknown, not a crash", () => {
    const monitor = buildMonitor(
      events(
        line(t(0), "night", "night.started", { detail: { runId: "night-6" } }),
        line(t(1), "triage", "triage.vitals", { job: "triage", detail: "not-an-object" }),
        line(t(2), "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS" } }),
      ),
      { admittedAt: t(0), dischargedAt: t(2), hoursOnShift: null, restarts: 0 },
    );
    expect(monitor.tiles.find((tile) => tile.key === "total")?.value).toBe("unknown");
    expect(monitor.tiles.find((tile) => tile.key === "hours")?.value).toBe("unknown");
  });

  it("buildMorningModel sets model.monitor from the night", () => {
    const model = buildMorningModel({
      events: nightSixEvents(),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/night-6.jsonl",
      runStamp: null,
    });
    expect(model.monitor).toBeDefined();
    expect(model.monitor?.startedAt).toBe(t(0));
    expect(model.monitor?.endedAt).toBe(t(11));
    expect(model.monitor?.beats).toHaveLength(8);
    expect(model.monitor?.tiles.find((tile) => tile.key === "total")).toMatchObject({ before: "24", after: "21", trend: "better" });
  });
});
