/**
 * Edge-case coverage for the nurse's pure readers: the timeline describer's
 * fallbacks, the JSONL parser's tolerances, the session store's malformed
 * records and the vitals coercion's null handling. Fixtures only — no files,
 * no network.
 */

import { describe, expect, it } from "vitest";
import {
  countRestarts,
  detailBoolean,
  detailNumber,
  detailString,
  detailStringArray,
  eventsInOrder,
  hoursBetween,
  mergeNightEvents,
  nightStartedAt,
  parseNightEvents,
  runIdOfNight,
  utcDateFromStamp,
} from "../../src/nurse/events.js";
import type { NightEvent } from "../../src/nurse/events.js";
import {
  clockTime,
  CRASH_MARK,
  describeEvent,
  renderTimelineText,
  RESUMED_MARK,
} from "../../src/nurse/timeline.js";
import { sessionIdsByJob } from "../../src/nurse/sessions.js";
import { diffVitals, toVitalsSnapshot } from "../../src/nurse/vitals.js";
import { line, NIGHT_START, nightJsonl } from "./fixtures.js";

const TS = "2026-12-19T21:04:11.532Z";

function ev(event: string, detail?: unknown, job?: string): NightEvent {
  return {
    ts: TS,
    agent: "night",
    event,
    index: 0,
    ...(job === undefined ? {} : { job }),
    ...(detail === undefined ? {} : { detail }),
  };
}

describe("timeline event descriptions", () => {
  it("describes every admission and planning step with its fallbacks", () => {
    expect(describeEvent(ev("triage.step.started", { step: "install" }))).toBe("admission step install started");
    expect(describeEvent(ev("triage.step.started", {}))).toBe("admission step ? started");
    expect(describeEvent(ev("triage.step.finished", { step: "build" }))).toBe("admission step build done");
    expect(describeEvent(ev("triage.step.finished", {}))).toBe("admission step ? done");
    expect(describeEvent(ev("triage.step.skipped", { step: "tests" }))).toBe("admission step tests already done, skipped");
    expect(describeEvent(ev("triage.step.skipped", {}))).toBe("admission step ? already done, skipped");
    expect(describeEvent(ev("triage.step.failed", { step: "audit", error: "boom" }))).toBe("admission step audit failed: boom");
    expect(describeEvent(ev("triage.step.failed", {}))).toBe("admission step ? failed: unknown error");
    expect(describeEvent(ev("plan.step.started"))).toBe("planning started");
    expect(describeEvent(ev("plan.step.finished"))).toBe("planning done");
    expect(describeEvent(ev("plan.step.skipped"))).toBe("planning already done, skipped");
    expect(describeEvent(ev("plan.step.failed", { error: "boom" }))).toBe("planning failed: boom");
    expect(describeEvent(ev("plan.step.failed", {}))).toBe("planning failed: unknown error");
    expect(describeEvent(ev("plan.ready", { jobCount: 3, droppedCount: 2 }))).toBe(
      "treatment plan ready: 3 jobs, 2 findings left over",
    );
    expect(describeEvent(ev("plan.ready", { jobCount: 3 }))).toBe("treatment plan ready: 3 jobs");
    expect(describeEvent(ev("plan.ready", {}))).toBe("treatment plan ready: 0 jobs");
    expect(describeEvent(ev("job.started", { title: "Fix it" }, "J01"))).toBe("started: Fix it");
    expect(describeEvent(ev("job.started", { branch: "b" }, "J01"))).toBe("started: no title");
    expect(describeEvent(ev("surgeon.started", { branch: "lazarus/job-J01" }, "J01"))).toBe(
      "worktree on branch lazarus/job-J01",
    );
    expect(describeEvent(ev("surgeon.started", {}, "J01"))).toBe("worktree on branch ?");
  });

  it("describes Tirion, test and gate results with their fallbacks", () => {
    expect(describeEvent(ev("tirion.finished", { timedOut: true }, "J01"))).toBe("CRASH: Tirion timed out after 0s");
    expect(describeEvent(ev("tirion.finished", { promptedForInput: true }, "J01"))).toBe(
      "CRASH: Tirion stopped to ask a human for input",
    );
    expect(describeEvent(ev("tirion.finished", { exitCode: 2 }, "J01"))).toBe("CRASH: Tirion exited with code 2");
    expect(describeEvent(ev("tirion.finished", { duration: 1500 }, "J01"))).toBe("Tirion finished in 2s");
    expect(describeEvent(ev("tirion.finished", {}, "J01"))).toBe("Tirion finished in 0s");
    expect(
      describeEvent(ev("tests.result", { passed: true, tests: { passed: 3, failed: 1 } }, "J01")),
    ).toBe("tests passed: 3 passed, 1 failed");
    expect(describeEvent(ev("tests.result", { passed: false, exitCode: 1 }, "J01"))).toBe("tests FAILED: exit code 1");
    expect(describeEvent(ev("tests.result", { passed: false }, "J01"))).toBe("tests FAILED: exit code ?");
    expect(describeEvent(ev("tests.result", undefined, "J01"))).toBe("tests FAILED: exit code ?");
    expect(describeEvent(ev("gate.result", { passed: false, reasons: ["bad"] }, "J01"))).toBe(
      "quality gate FAILED: bad",
    );
    expect(describeEvent(ev("job.rejected", { reasons: ["r"] }, "J01"))).toBe("REJECTED at unknown stage: r");
    expect(describeEvent(ev("job.needs_human", { reasons: ["r"] }, "J01"))).toBe(
      "NEEDS HUMAN after 2 attempts: r",
    );
    expect(describeEvent(ev("job.merged", { commitSha: "0123456789abcdef", pushed: false }, "J01"))).toBe(
      "merged as 0123456789",
    );
    expect(describeEvent(ev("job.merged", {}, "J01"))).toBe("merged");
  });

  it("summarizes triage vitals tolerantly", () => {
    expect(describeEvent(ev("triage.vitals", "text"))).toBe("vitals recorded");
    expect(describeEvent(ev("triage.vitals", {}))).toBe("vitals recorded: build unknown");
    expect(
      describeEvent(ev("triage.vitals", { build: { ok: false }, tests: { passed: 2, failed: 1 } })),
    ).toBe("vitals recorded: build failing, tests 2 passed / 1 failed");
    expect(
      describeEvent(
        ev("triage.vitals", {
          build: { ok: true },
          audit: { counts: { info: "a", low: "b", moderate: "c", high: "d", critical: "e" } },
        }),
      ),
    ).toBe("vitals recorded: build passing, audit 0 findings");
    expect(describeEvent(ev("triage.vitals", { audit: {} }))).toBe(
      "vitals recorded: build unknown, audit 0 findings",
    );
    expect(describeEvent(ev("triage.vitals", { outdated: { count: "x" } }))).toBe(
      "vitals recorded: build unknown, 0 outdated deps",
    );
  });

  it("keeps unknown events as compact detail and parses clock times", () => {
    expect(describeEvent(ev("surgeon.mystery"))).toBe("");
    const long = describeEvent(ev("surgeon.mystery", { note: "x".repeat(200) }));
    expect(long).toHaveLength(120);
    expect(long.endsWith("...")).toBe(true);
    expect(clockTime(TS)).toBe("21:04:11");
    expect(clockTime("not-a-timestamp")).toBe("not-a-timestamp");
  });

  it("still renders the fixture night with its marks", () => {
    const timeline = renderTimelineText(parseNightEvents(nightJsonl()));
    expect(timeline).toContain(RESUMED_MARK);
    expect(timeline).toContain(CRASH_MARK);
    expect(countRestarts(parseNightEvents(nightJsonl()))).toBe(2);
  });
});

describe("event log parsing tolerances", () => {
  it("skips lines whose required fields are not strings and keeps detail optional", () => {
    const parsed = parseNightEvents(
      [
        '{"ts":5,"agent":"a","event":"e"}',
        '{"ts":"t","agent":7,"event":"e"}',
        '{"ts":"t","agent":"a","event":[]}',
        '{"ts":"t","agent":"a","event":"e"}',
      ].join("\n"),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.detail).toBeUndefined();
  });

  it("reads detail fields as missing when the detail is not an object", () => {
    const bare: NightEvent = { ts: "t", agent: "a", event: "e", index: 0, detail: "text" };
    expect(detailString(bare, "x")).toBeUndefined();
    expect(detailNumber(bare, "x")).toBeUndefined();
    expect(detailBoolean(bare, "x")).toBeUndefined();
    expect(detailStringArray(bare, "x")).toEqual([]);
    const noDetail: NightEvent = { ts: "t", agent: "a", event: "e", index: 0 };
    expect(detailString(noDetail, "x")).toBeUndefined();
    expect(detailStringArray({ ...bare, detail: { x: 1 } }, "x")).toEqual([]);
  });

  it("falls back to undefined when the run stamp holds no readable time", () => {
    expect(nightStartedAt([], "garbage")).toBeUndefined();
    expect(nightStartedAt([], "2026-12-19Txx-xx-xxZ")).toBeUndefined();
    expect(utcDateFromStamp("garbage")).toBeUndefined();
    expect(hoursBetween(undefined, TS)).toBeNull();
    expect(line(NIGHT_START, "night", "night.started")).toContain("night.started");
  });
});

describe("Tirion session bookkeeping", () => {
  it("maps session ids to jobs, skipping malformed records", () => {
    expect(sessionIdsByJob("not json").size).toBe(0);
    expect(sessionIdsByJob('{"id":"s"}').size).toBe(0);
    const byJob = sessionIdsByJob(
      JSON.stringify([
        42,
        null,
        "text",
        { id: 5, metadata: { lazarusJobId: "J01" } },
        { id: "", metadata: { lazarusJobId: "J01" } },
        { id: "s1", metadata: "nope" },
        { id: "s2" },
        { id: "s3", metadata: { lazarusJobId: 7 } },
        { id: "s4", metadata: { lazarusJobId: "" } },
        { id: "s5", metadata: { lazarusJobId: "J01" } },
        { id: "s6", metadata: { lazarusJobId: "J01" } },
      ]),
    );
    expect(byJob.size).toBe(1);
    expect(byJob.get("J01")).toBe("s6");
  });
});

describe("vitals field tolerances", () => {
  const PROOF = {
    sonarUrl: "https://sonarcloud.io/dashboard?id=Swastikkkkk_request",
    logPath: "runs/2026-12-19T21-04-11Z.jsonl",
  };

  it("reads missing vitals sections and malformed numbers as null, never as zero", () => {
    const sparse = toVitalsSnapshot({ sonar: { status: "ok" } });
    expect(sparse).toEqual({
      buildOk: null,
      testsPassed: null,
      coverage: null,
      bugs: null,
      vulnerabilities: null,
      securityHotspots: null,
      codeSmells: null,
      auditTotal: null,
      outdatedCount: null,
    });
    for (const row of diffVitals(sparse, undefined, PROOF)) {
      expect(row.before).toBeNull();
      expect(row.after).toBeNull();
      expect(row.arrow).toBe("unknown");
    }
    const malformed = toVitalsSnapshot({
      build: { ok: "yes" },
      tests: { passed: "x" },
      audit: { counts: { info: "a", low: 1, moderate: "c", high: 2, critical: "e" } },
      outdated: { count: "z" },
    });
    expect(malformed).toMatchObject({ buildOk: null, testsPassed: null, auditTotal: 3, outdatedCount: null });
    expect(toVitalsSnapshot({ audit: {} })).toMatchObject({ auditTotal: 0 });
  });
});

describe("reading one night across its files", () => {
  it("reads the shared run id from night.started's detail and nothing else", () => {
    const night = parseNightEvents(
      [
        line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: "night-6" } }),
        line("2026-12-20T20:01:00.000Z", "night", "night.resumed", { detail: {} }),
      ].join("\n"),
    );
    expect(runIdOfNight(night)).toBe("night-6");
    expect(runIdOfNight(parseNightEvents(line("2026-12-20T20:00:00.000Z", "night", "night.started", {})))).toBeUndefined();
    expect(runIdOfNight([])).toBeUndefined();
    expect(
      runIdOfNight(parseNightEvents(line("2026-12-20T20:00:00.000Z", "night", "job.merged", { detail: { runId: "night-x" } }))),
    ).toBeUndefined();
  });

  it("merges the files' events in time order, keeping each file's order inside equal timestamps", () => {
    const first = parseNightEvents(
      [
        line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: "night-6" } }),
        line("2026-12-20T20:01:00.000Z", "night", "job.merged", { job: "J01" }),
      ].join("\n"),
    );
    const second = parseNightEvents(
      [
        line("2026-12-21T01:30:00.000Z", "night", "night.started", { detail: { runId: "night-6" } }),
        line("2026-12-21T01:30:00.000Z", "night", "night.resumed", { detail: {} }),
      ].join("\n"),
    );
    const merged = mergeNightEvents([first, second]);
    expect(merged).toHaveLength(4);
    expect(eventsInOrder(merged).map((event) => event.event)).toEqual([
      "night.started",
      "job.merged",
      "night.started",
      "night.resumed",
    ]);
    // Equal timestamps keep the file order: the resumed line stays after the second file's started line.
    expect(merged[2]?.index).toBeLessThan(merged[3]?.index);
  });
});
