/**
 * The morning report shows the traced calls' ids: every job row lists its
 * trace ids, the night summary shows the Planner's trace id and path, and a
 * step without a trace id renders as "none".
 */

import { describe, expect, it } from "vitest";
import { buildMorningModel } from "../../src/nurse/chart.js";
import { renderChartHtml } from "../../src/nurse/html.js";
import { renderMorningMarkdown } from "../../src/nurse/markdown.js";
import { parseNightEvents } from "../../src/nurse/events.js";
import { BEFORE_VITALS, line, nurseEnv, NIGHT_START } from "./fixtures.js";

function t(offsetSeconds: number): string {
  return new Date(Date.parse(NIGHT_START) + offsetSeconds * 1000).toISOString();
}

function tracedNight(options: { withPlanner?: boolean } = {}): string {
  const lines = [
    line(t(0), "night", "night.started", { detail: { runId: "night-2026-12-19" } }),
    line(t(1), "triage", "triage.vitals", { job: "triage", detail: BEFORE_VITALS }),
  ];
  if (options.withPlanner !== false) {
    lines.push(
      line(t(2), "planner", "planner.path", {
        detail: { mode: "agent", path: "agent", reason: "model plan accepted", traceId: "trace-planner" },
      }),
    );
  }
  lines.push(
    line(t(3), "night", "job.started", { job: "J01", detail: { title: "Fix J01", branch: "lazarus/job-J01" } }),
    line(t(4), "surgeon", "tirion.finished", {
      job: "J01",
      detail: { exitCode: 0, duration: 1000, timedOut: false, promptedForInput: false, traceId: "trace-surgeon" },
    }),
    line(t(5), "gate", "gate.result", {
      job: "J01",
      detail: {
        jobId: "J01",
        branch: "lazarus/job-J01",
        status: "OK",
        projectStatus: "OK",
        passed: true,
        conditions: [],
        failingConditions: [],
        analysisUrl: null,
        reasons: [],
        traceId: "trace-gate",
      },
    }),
    line(t(6), "merge", "job.merged", {
      job: "J01",
      detail: {
        jobId: "J01",
        branch: "lazarus/job-J01",
        commitSha: "5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90",
        status: "merged",
        passed: true,
        merged: true,
        alreadyMerged: false,
        pushed: true,
        reasons: [],
      },
    }),
    line(t(7), "night", "job.started", { job: "J09", detail: { title: "Fix J09", branch: "lazarus/job-J09" } }),
    line(t(8), "merge", "job.merged", {
      job: "J09",
      detail: {
        jobId: "J09",
        branch: "lazarus/job-J09",
        commitSha: "aaaaaaaabbbbbbbbccccccccddddeeeeffff0000",
        status: "merged",
        passed: true,
        merged: true,
        alreadyMerged: false,
        pushed: true,
        reasons: [],
      },
    }),
    line(t(9), "night", "night.finished", {
      detail: { reason: "plan_complete", jobsAttempted: 2, jobsMerged: 2, jobsNeedsHuman: 0, jobsSkipped: 0, runStamp: "2026-12-19T21-04-11Z" },
    }),
  );
  return `${lines.join("\n")}\n`;
}

function modelFor(jsonl: string) {
  return buildMorningModel({
    events: parseNightEvents(jsonl),
    checkpointRecords: [],
    sessionIds: new Map(),
    env: nurseEnv(),
    jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
    runStamp: "2026-12-19T21-04-11Z",
  });
}

describe("the morning report's trace ids", () => {
  it("shows each job row its trace ids and the night summary the Planner's, in both formats", () => {
    const model = modelFor(tracedNight());
    const markdown = renderMorningMarkdown(model);
    const html = renderChartHtml(model);
    for (const report of [markdown, html]) {
      expect(report).toContain("traces trace-surgeon, trace-gate");
      expect(report).toContain("trace trace-planner, path agent");
    }
    expect(model.planner).toEqual({ traceId: "trace-planner", path: "agent" });
    expect(model.treatments.find((entry) => entry.jobId === "J01")?.traceIds).toEqual(["trace-surgeon", "trace-gate"]);
  });

  it("renders a step without a trace id as none", () => {
    const model = modelFor(tracedNight());
    const markdown = renderMorningMarkdown(model);
    const html = renderChartHtml(model);
    // J09 merged without any traced call of its own.
    for (const report of [markdown, html]) {
      expect(report).toContain("traces none");
    }
    expect(model.treatments.find((entry) => entry.jobId === "J09")?.traceIds).toEqual([]);
  });

  it("renders the Planner's missing trace id and path as none and unknown", () => {
    const model = modelFor(tracedNight({ withPlanner: false }));
    for (const report of [renderMorningMarkdown(model), renderChartHtml(model)]) {
      expect(report).toContain("trace none, path unknown");
    }
  });
});
