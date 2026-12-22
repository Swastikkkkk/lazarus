import { describe, expect, it } from "vitest";
import {
  countRestarts,
  hoursBetween,
  nightStartedAt,
  parseNightEvents,
  utcDateFromStamp,
} from "../../src/nurse/events.js";
import { CRASH_MARK, renderTimelineText, RESUMED_MARK } from "../../src/nurse/timeline.js";
import { line, NIGHT_START, nightJsonl } from "./fixtures.js";

describe("timeline", () => {
  it("keeps log order for events that share a timestamp", () => {
    const raw = [
      line(NIGHT_START, "verifier", "tests.result", { job: "J01", detail: { passed: true } }),
      line(NIGHT_START, "gate", "gate.result", { job: "J01", detail: { passed: true } }),
      line(NIGHT_START, "merge", "job.merged", { job: "J01", detail: { commitSha: "abc" } }),
    ].join("\n");
    const events = parseNightEvents(raw);
    const timeline = renderTimelineText(events);
    const testsAt = timeline.indexOf("tests.result");
    const gateAt = timeline.indexOf("gate.result");
    const mergedAt = timeline.indexOf("job.merged");
    expect(testsAt).toBeGreaterThanOrEqual(0);
    expect(gateAt).toBeGreaterThan(testsAt);
    expect(mergedAt).toBeGreaterThan(gateAt);
  });

  it("orders by timestamp when the file holds an out-of-order line", () => {
    const later = new Date(Date.parse(NIGHT_START) + 5_000).toISOString();
    const raw = [
      line(later, "night", "night.finished", { detail: {} }),
      line(NIGHT_START, "night", "night.started", { detail: {} }),
    ].join("\n");
    const timeline = renderTimelineText(parseNightEvents(raw));
    expect(timeline.indexOf("night.started")).toBeLessThan(timeline.indexOf("night.finished"));
  });

  it("shows the time, the agent, the event and the job on every line", () => {
    const raw = line(NIGHT_START, "night", "job.started", {
      job: "J07",
      detail: { title: "Replace tough-cookie 2.x", branch: "lazarus/job-J07" },
    });
    const timeline = renderTimelineText(parseNightEvents(raw));
    expect(timeline).toBe("21:04:11 night    job.started [J07] started: Replace tough-cookie 2.x");
  });

  it("shows resumes explicitly with the resume message", () => {
    const timeline = renderTimelineText(parseNightEvents(nightJsonl()));
    expect(timeline).toContain(RESUMED_MARK);
    expect(timeline).toContain("resumed at job 3 of 60, 5 steps skipped");
  });

  it("shows crashes explicitly: a timed-out Tirion session", () => {
    const timeline = renderTimelineText(parseNightEvents(nightJsonl()));
    expect(timeline).toContain(`${CRASH_MARK}: Tirion timed out after 5400s`);
  });

  it("shows rejections and merges with their results", () => {
    const timeline = renderTimelineText(parseNightEvents(nightJsonl()));
    expect(timeline).toContain("REJECTED at verification: tests failed: 3 failed");
    expect(timeline).toContain("NEEDS HUMAN after 2 attempts");
    expect(timeline).toContain("merged as 5f1a2b3c4d");
    expect(timeline).toContain("gate OK");
  });

  it("shows a partly fixed job with its note, and the bare mark without one", () => {
    const raw = [
      line(NIGHT_START, "night", "job.merged", { job: "J01", detail: { commitSha: "abc" } }),
      line(NIGHT_START, "night", "job.partial", { job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail" } }),
      line(NIGHT_START, "night", "job.partial", { job: "J02", detail: { jobId: "J02" } }),
    ].join("\n");
    const timeline = renderTimelineText(parseNightEvents(raw));
    expect(timeline).toContain("job.partial [J01] partly fixed: fixed 8 of 10 target tests; 2 still fail");
    expect(timeline).toContain("job.partial [J02] partly fixed");
  });

  it("keeps an unknown event in the timeline instead of dropping it", () => {
    const raw = line(NIGHT_START, "surgeon", "surgeon.newThing", { job: "J01", detail: { note: "hello" } });
    const timeline = renderTimelineText(parseNightEvents(raw));
    expect(timeline).toContain("surgeon.newThing [J01]");
    expect(timeline).toContain("hello");
  });

  it("skips torn or non-JSON lines instead of losing the night", () => {
    const raw = [
      line(NIGHT_START, "night", "night.started", { detail: {} }),
      '{"ts":"2026-12-19T21:04:12',
      "not json at all",
      "[]",
      "",
    ].join("\n");
    const events = parseNightEvents(raw);
    expect(events).toHaveLength(1);
    expect(events[0]?.event).toBe("night.started");
  });
});

describe("restart count", () => {
  it("counts night.resumed events", () => {
    expect(countRestarts(parseNightEvents(nightJsonl()))).toBe(2);
  });

  it("is zero for a night that never restarted", () => {
    const raw = line(NIGHT_START, "night", "night.started", { detail: {} });
    expect(countRestarts(parseNightEvents(raw))).toBe(0);
  });
});

describe("night times", () => {
  it("takes the night start from the first event", () => {
    const events = parseNightEvents(nightJsonl());
    expect(nightStartedAt(events)).toBe(NIGHT_START);
  });

  it("falls back to the run stamp when the log holds no readable events", () => {
    expect(nightStartedAt([], "2026-12-19T21-04-11Z")).toBe("2026-12-19T21:04:11.000Z");
    expect(nightStartedAt([])).toBeUndefined();
  });

  it("reads the UTC date from a run stamp", () => {
    expect(utcDateFromStamp("2026-12-19T21-04-11Z")).toBe("2026-12-19");
    expect(utcDateFromStamp("garbage")).toBeUndefined();
  });

  it("measures hours on shift to a tenth", () => {
    const start = "2026-12-19T21:04:11.000Z";
    const end = "2026-12-20T03:04:11.000Z";
    expect(hoursBetween(start, end)).toBe(6);
    expect(hoursBetween(undefined, end)).toBeNull();
    expect(hoursBetween(end, start)).toBeNull();
  });
});
