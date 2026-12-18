import { describe, expect, it } from "vitest";
import { collectComplications, plainFailures } from "../../src/nurse/chart.js";
import { parseNightEvents, type NightEvent } from "../../src/nurse/events.js";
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