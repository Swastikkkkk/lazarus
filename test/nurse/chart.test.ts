import { describe, expect, it } from "vitest";
import { buildMorningModel, collectComplications, formatDurationSeconds, plainFailures } from "../../src/nurse/chart.js";
import { jobNoSafeFixEntries, parseNightEvents, type NightEvent } from "../../src/nurse/events.js";
import { line, NIGHT_START } from "./fixtures.js";

function t(offsetSeconds: number): string {
  return new Date(Date.parse(NIGHT_START) + offsetSeconds * 1000).toISOString();
}

function events(...lines: string[]): NightEvent[] {
  return parseNightEvents(lines.join("\n"));
}

describe("collectComplications", () => {
  it("turns a job's night.time_left event into a skipped complication", () => {
    const ordered = events(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.started", { job: "J07", detail: { title: "Bump eslint" } }),
      line(t(2), "night", "night.time_left", { job: "J07", detail: { minutesLeft: 4 } }),
    );
    const complications = collectComplications(ordered, false, new Map([["J07", "Bump eslint"]]));
    expect(complications).toEqual([
      { kind: "skipped", job: "J07", title: "Bump eslint", text: "J07: not enough time left in the night" },
    ]);
  });

  it("keeps a night-level time skip as its own complication when no job is named", () => {
    const ordered = events(line(t(0), "night", "night.time_left", { detail: { minutesLeft: 0 } }));
    // No titles map given: the default empty map leaves the title undefined.
    const complications = collectComplications(ordered, false);
    expect(complications).toEqual([
      { kind: "skipped", text: "not enough time left in the night" },
    ]);
  });

  it("carries the job title on rejected, needs-human and crash complications", () => {
    const ordered = events(
      line(t(0), "verifier", "job.rejected", { job: "J02", detail: { stage: "verification", reasons: ["tests failed"] } }),
      line(t(1), "night", "job.needs_human", { job: "J02", detail: { attempts: 2, reasons: ["tests failed"] } }),
      line(t(2), "surgeon", "tirion.finished", { job: "J03", detail: { exitCode: 1, duration: 1000, timedOut: false, promptedForInput: false } }),
    );
    const titles = new Map([
      ["J02", "Update form-data to the latest version"],
      ["J03", "Review security hotspot on lib/copy.js"],
    ]);
    const complications = collectComplications(ordered, false, titles);
    expect(complications[0]).toMatchObject({
      kind: "rejected fix",
      job: "J02",
      title: "Update form-data to the latest version",
      text: "J02 was rejected at verification: tests failed",
    });
    expect(complications[1]).toMatchObject({
      kind: "needs a human",
      job: "J02",
      title: "Update form-data to the latest version",
      text: "J02 needs a human after 2 attempts: tests failed",
    });
    expect(complications[2]).toMatchObject({
      kind: "crash",
      job: "J03",
      title: "Review security hotspot on lib/copy.js",
      text: "J03: Tirion exited with code 1",
    });
  });

  it("still reports the unclosed log as a night-level crash", () => {
    const complications = collectComplications([], true);
    expect(complications).toEqual([
      { kind: "crash", text: "the log ends without night.finished: the night never closed cleanly" },
    ]);
  });
});

describe("plainFailures", () => {
  it("does not call a skipped job a failure", () => {
    const complications = [
      { kind: "skipped" as const, job: "J07", text: "J07: not enough time left in the night" },
    ];
    expect(plainFailures(new Map(), complications)).toEqual(["Nothing failed."]);
  });

  it("lists only the jobs that really failed", () => {
    const complications = [
      { kind: "skipped" as const, job: "J07", text: "J07: not enough time left in the night" },
      { kind: "crash" as const, job: "J03", text: "J03: Tirion exited with code 1" },
    ];
    expect(plainFailures(new Map([["J03", "Review hotspot"]]), complications)).toEqual([
      "J03 (Review hotspot) failed: J03: Tirion exited with code 1.",
    ]);
  });
});

describe("jobNoSafeFixEntries", () => {
  it("reads job.no_safe_fix events with the title from job.started", () => {
    const ordered = events(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.started", { job: "J09", detail: { title: "Fix 1 SonarQube vulnerability in lib/helpers.js", branch: "lazarus/job-J09" } }),
      line(t(2), "night", "job.no_safe_fix", { job: "J09", detail: { jobId: "J09", reason: "no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication" } }),
    );
    expect(jobNoSafeFixEntries(ordered)).toEqual([
      {
        jobId: "J09",
        title: "Fix 1 SonarQube vulnerability in lib/helpers.js",
        reason: "no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication",
      },
    ]);
  });

  it("accepts the job id from the detail alone and skips events without a reason", () => {
    const ordered = events(
      line(t(0), "night", "job.no_safe_fix", { detail: { jobId: "J11", reason: "no safe fix: keep MD5" } }),
      line(t(1), "night", "job.no_safe_fix", { job: "J12", detail: {} }),
    );
    expect(jobNoSafeFixEntries(ordered)).toEqual([{ jobId: "J11", reason: "no safe fix: keep MD5" }]);
  });

  it("lands in the chart model next to the planner's noSafeFix list, not among failures or doctor items", () => {
    const ordered = events(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.started", { job: "J09", detail: { title: "Fix helpers.js" } }),
      line(t(2), "night", "job.no_safe_fix", { job: "J09", detail: { reason: "no safe fix: javascript:S4790" } }),
      line(t(3), "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS", noSafeFix: 1 } }),
    );
    const model = buildMorningModel({
      events: ordered,
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: null,
      runStamp: null,
    });
    expect(model.noSafeFix).toEqual([]);
    expect(model.jobNoSafeFix).toEqual([{ jobId: "J09", title: "Fix helpers.js", reason: "no safe fix: javascript:S4790" }]);
    expect(model.failures).toEqual(["Nothing failed."]);
    expect(model.doctor).toEqual([]);
    expect(model.complications).toEqual([]);
  });
});

describe("buildMorningModel over a night's several log files", () => {
  const FIRST = "runs/2026-12-20T20-00-00Z.jsonl";
  const SECOND = "runs/2026-12-21T01-30-00Z.jsonl";

  it("keeps the one jsonlPath as the only proof file when no list is given", () => {
    const model = buildMorningModel({
      events: parseNightEvents(line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } })),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: FIRST,
      runStamp: null,
    });
    expect(model.logProofPaths).toEqual([FIRST]);
  });

  it("closes at the last night.finished across the files, counting restarts across them", () => {
    const events = parseNightEvents(
      [
        line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
        line("2026-12-21T01:30:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
        line("2026-12-21T01:30:01.000Z", "night", "night.resumed", { detail: { message: "resumed" } }),
        line("2026-12-21T02:00:00.000Z", "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS" } }),
      ].join("\n"),
    );
    const model = buildMorningModel({
      events,
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: FIRST,
      logProofPaths: [FIRST, SECOND],
      runStamp: null,
    });
    expect(model.logProofPaths).toEqual([FIRST, SECOND]);
    expect(model.admittedAt).toBe("2026-12-20T20:00:00.000Z");
    expect(model.dischargedAt).toBe("2026-12-21T02:00:00.000Z");
    expect(model.hoursOnShift).toBe(6);
    expect(model.restarts).toBe(1);
  });

  it("closes at the last event when no file of a multi-file night wrote night.finished", () => {
    const events = parseNightEvents(
      [
        line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
        line("2026-12-21T01:35:00.000Z", "night", "night.watch", { detail: {} }),
      ].join("\n"),
    );
    const model = buildMorningModel({
      events,
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: FIRST,
      logProofPaths: [FIRST, SECOND],
      runStamp: null,
    });
    expect(model.dischargedAt).toBe("2026-12-21T01:35:00.000Z");
    expect(model.hoursOnShift).toBe(5.6);
  });

  it("leaves a single-file night without night.finished still on shift, as today", () => {
    const events = parseNightEvents(
      [
        line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
        line("2026-12-20T20:05:00.000Z", "night", "night.watch", { detail: {} }),
      ].join("\n"),
    );
    const model = buildMorningModel({
      events,
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: FIRST,
      runStamp: null,
    });
    expect(model.logProofPaths).toEqual([FIRST]);
    expect(model.dischargedAt).toBeNull();
    expect(model.hoursOnShift).toBeNull();
  });
});

describe("formatDurationSeconds", () => {
  it("renders a span the way the reports show it", () => {
    expect(formatDurationSeconds(0)).toBe("0s");
    expect(formatDurationSeconds(-5)).toBe("0s");
    expect(formatDurationSeconds(Number.NaN)).toBe("0s");
    expect(formatDurationSeconds(Number.POSITIVE_INFINITY)).toBe("0s");
    expect(formatDurationSeconds(0.5)).toBe("0s");
    expect(formatDurationSeconds(45)).toBe("45s");
    expect(formatDurationSeconds(60)).toBe("1m");
    expect(formatDurationSeconds(90)).toBe("1m 30s");
    expect(formatDurationSeconds(3600)).toBe("1h");
    expect(formatDurationSeconds(7200)).toBe("2h");
    expect(formatDurationSeconds(3660)).toBe("1h 1m");
    expect(formatDurationSeconds(3725)).toBe("1h 2m 5s");
    expect(formatDurationSeconds(60_000)).toBe("16h 40m");
  });
});

describe("the restarts' stated gap in the model", () => {
  const LOG = "runs/2026-12-22T21-00-00Z.jsonl";

  it("carries the summed gap seconds of a one-file night's restarts, hours from the first to the last event", () => {
    const model = buildMorningModel({
      events: parseNightEvents(
        [
          line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
          line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 900 } }),
          line("2026-12-22T21:20:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 300 } }),
          line("2026-12-22T21:25:00.000Z", "night", "night.finished", { detail: { reason: "plan_complete" } }),
        ].join("\n"),
      ),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: LOG,
      runStamp: null,
    });
    expect(model.admittedAt).toBe("2026-12-22T21:00:00.000Z");
    expect(model.dischargedAt).toBe("2026-12-22T21:25:00.000Z");
    expect(model.hoursOnShift).toBe(0.4);
    expect(model.restarts).toBe(2);
    expect(model.restartsDownSeconds).toBe(1200);
  });

  it("carries null when the restarts stated no gap seconds", () => {
    const model = buildMorningModel({
      events: parseNightEvents(
        [
          line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
          line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { message: "resumed" } }),
          line("2026-12-22T21:25:00.000Z", "night", "night.finished", { detail: { reason: "plan_complete" } }),
        ].join("\n"),
      ),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: LOG,
      runStamp: null,
    });
    expect(model.restarts).toBe(1);
    expect(model.restartsDownSeconds).toBeNull();
  });
});

describe("the partial text of merged jobs", () => {
  function modelWith(...lines: string[]) {
    return buildMorningModel({
      events: parseNightEvents(lines.join("\n")),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: null,
      runStamp: null,
    });
  }

  it("carries one fully fixed and one partly fixed job, and the last job.partial counts", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.started", { job: "J01", detail: { title: "Fix the 10 failing tests" } }),
      line(t(2), "merge", "job.merged", { job: "J01", detail: { commitSha: "a".repeat(40) } }),
      line(t(3), "night", "job.started", { job: "J02", detail: { title: "Fix the remaining tests" } }),
      line(t(4), "merge", "job.merged", { job: "J02", detail: { commitSha: "b".repeat(40) } }),
      line(t(5), "night", "job.partial", { job: "J02", detail: { jobId: "J02", note: "fixed 5 of 10 target tests; 5 still fail: tests/a.test.js" } }),
      line(t(6), "night", "job.partial", { job: "J02", detail: { jobId: "J02", note: "fixed 8 of 10 target tests; 2 still fail: tests/a.test.js, tests/b.test.js" } }),
    );
    expect(model.treatments.map((entry) => [entry.jobId, entry.partial])).toEqual([
      ["J01", undefined],
      ["J02", "fixed 8 of 10 target tests; 2 still fail"],
    ]);
  });

  it("keeps a note without a list of names whole and skips a job.partial without a note", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.started", { job: "J03", detail: { title: "Fix J03" } }),
      line(t(2), "merge", "job.merged", { job: "J03", detail: { commitSha: "c".repeat(40) } }),
      line(t(3), "night", "job.partial", { job: "J03", detail: { jobId: "J03", note: "fixed 1 of 2 target tests; 1 still fail" } }),
      line(t(4), "night", "job.started", { job: "J04", detail: { title: "Fix J04" } }),
      line(t(5), "merge", "job.merged", { job: "J04", detail: { commitSha: "d".repeat(40) } }),
      line(t(6), "night", "job.partial", { job: "J04", detail: { jobId: "J04" } }),
    );
    expect(model.treatments.map((entry) => [entry.jobId, entry.partial])).toEqual([
      ["J03", "fixed 1 of 2 target tests; 1 still fail"],
      ["J04", undefined],
    ]);
  });
});

describe("the still-failing test files of the model", () => {
  function modelWith(...lines: string[]) {
    return buildMorningModel({
      events: parseNightEvents(lines.join("\n")),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: {},
      jsonlPath: null,
      runStamp: null,
    });
  }

  /** One triage.vitals line whose tests carry the given failedGroups. */
  function vitalsLine(offsetSeconds: number, failedGroups: unknown): string {
    return line(t(offsetSeconds), "triage", "triage.vitals", { job: "triage-after", detail: { tests: { failedGroups } } });
  }

  it("carries the failedGroups files of the last measurement when it comes after the last job", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.started", { job: "J01", detail: { title: "Fix the 3 failing tests in tests/a.test.js" } }),
      vitalsLine(2, [{ file: "tests/a.test.js", names: ["x"], errors: [] }]),
      line(t(3), "merge", "job.merged", { job: "J01", detail: { commitSha: "a".repeat(40) } }),
      vitalsLine(4, [
        { file: "tests/b.test.js", names: ["y"], errors: [] },
        { file: "tests/a.test.js", names: ["z"], errors: [] },
        { file: "tests/b.test.js", names: ["w"], errors: [] },
      ]),
    );
    // The last measurement's groups, in order, deduplicated.
    expect(model.stillFailingFiles).toEqual(["tests/b.test.js", "tests/a.test.js"]);
  });

  it("carries an empty list when the measurement after the last job lists no failing file", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.merged", { job: "J01", detail: { commitSha: "a".repeat(40) } }),
      vitalsLine(2, []),
    );
    expect(model.stillFailingFiles).toEqual([]);
  });

  it("reads nothing from a torn measurement and keeps the empty list", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.merged", { job: "J01", detail: { commitSha: "a".repeat(40) } }),
      line(t(2), "triage", "triage.vitals", { job: "triage-after", detail: "not an object" }),
    );
    expect(model.stillFailingFiles).toEqual([]);
  });

  it("stays absent when the last measurement came before the last job", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      vitalsLine(1, [{ file: "tests/a.test.js", names: ["x"], errors: [] }]),
      line(t(2), "night", "job.started", { job: "J02", detail: { title: "Fix the 1 failing test in tests/b.test.js" } }),
    );
    expect(model.stillFailingFiles).toBeUndefined();
  });

  it("stays absent when the night logged no measurement at all", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      line(t(1), "night", "job.merged", { job: "J01", detail: { commitSha: "a".repeat(40) } }),
    );
    expect(model.stillFailingFiles).toBeUndefined();
  });

  it("stays absent when the night logged no job, however late the measurement", () => {
    const model = modelWith(
      line(t(0), "night", "night.started", { detail: { runId: "night-1" } }),
      vitalsLine(1, [{ file: "tests/a.test.js", names: ["x"], errors: [] }]),
    );
    expect(model.stillFailingFiles).toBeUndefined();
  });
});