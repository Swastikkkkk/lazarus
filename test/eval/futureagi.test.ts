/**
 * Tests for the Future AGI evaluation layer: a fake model and a fake cloud
 * evaluator only, no network and no real keys.
 */

import { describe, expect, it } from "vitest";

import type { MorningModel } from "../../src/nurse/chart.js";
import {
  buildEvalCases,
  createFutureAgiEvaluator,
  runLocalChecks,
  summarize,
  type CloudEvaluator,
  type ScoredResult,
} from "../../src/eval/futureagi.js";

const KEY = "fi-test-key-abc123";
const SECRET = "fi-test-secret-def456";

function fakeModel(overrides: Partial<MorningModel> = {}): MorningModel {
  return {
    patientName: "Swastikkkkk/request",
    admittedAt: null,
    dischargedAt: null,
    hoursOnShift: 6,
    restarts: 1,
    logProofPath: null,
    vitalsRows: [],
    timeline: "",
    treatments: [],
    complications: [],
    failures: [],
    doctor: [],
    planner: { traceId: null, path: null },
    runStamp: null,
    noSafeFix: [],
    skippedNoSafeFix: [],
    knownNoSafeFix: [],
    ...overrides,
  };
}

function fakeTreatment(jobId: string, title: string) {
  return {
    jobId,
    title,
    commitMessage: `tirion: ${title}`,
    commitSha: "abc1234",
    commitLink: null,
    sessionId: null,
    sessionLink: null,
    gateStatus: "passed",
    gateLink: null,
    gateConditions: [],
    traceIds: [],
  };
}

/** Records every cloud call and answers with fixed scores. */
function recordingEvaluator(scores: Record<string, number>): CloudEvaluator & { calls: Array<{ metric: string; inputs: Record<string, string | string[]>; options?: { timeout?: number } }> } {
  const calls: Array<{ metric: string; inputs: Record<string, string | string[]>; options?: { timeout?: number } }> = [];
  return {
    calls,
    async evaluate(metric, inputs, options) {
      calls.push({ metric, inputs, options });
      return { eval_results: [{ output: scores[metric] ?? 0, reason: `why ${metric}` }] };
    },
  };
}

describe("buildEvalCases", () => {
  it("builds the handover case from the card text and plain model facts", () => {
    const model = fakeModel({
      treatments: [fakeTreatment("J01", "Fix the build")],
      failures: ["J02 failed twice"],
      doctor: ["J03 needs a human"],
      noSafeFix: [{ name: "left-pad", severity: "critical", reason: "no patch exists" }],
      vitalsRows: [{ label: "tests passing", before: "10", after: "12", arrow: "up", proofUrl: null }],
    });
    const cases = buildEvalCases(model, "the card text");

    expect(cases[0]?.name).toBe("handover");
    expect(cases[0]?.response).toBe("the card text");
    expect(cases[0]?.context).toEqual([
      "merged job J01: Fix the build",
      "quality gate: passed",
      "commit: abc1234",
      "J02 failed twice",
      "J03 needs a human",
      "no safe fix for left-pad (critical): no patch exists",
      "vital tests passing: 10 -> 12",
    ]);
  });

  it("adds one ticket case per treatment with that treatment's facts", () => {
    const model = fakeModel({
      treatments: [fakeTreatment("J01", "Fix the build"), fakeTreatment("J02", "Raise coverage")],
      failures: ["J03 failed"],
    });
    const cases = buildEvalCases(model, "card");

    expect(cases.map((testCase) => testCase.name)).toEqual(["handover", "ticket:J01", "ticket:J02"]);
    expect(cases[1]?.response).toBe("Fix the build");
    expect(cases[1]?.context).toEqual(["merged job J01: Fix the build", "quality gate: passed", "commit: abc1234"]);
    expect(cases[2]?.response).toBe("Raise coverage");
    expect(cases[2]?.context).toEqual(["merged job J02: Raise coverage", "quality gate: passed", "commit: abc1234"]);
  });
});

describe("runLocalChecks", () => {
  it("fails a 70-character title and passes a short one", () => {
    const long = "x".repeat(70);
    const model = fakeModel({ treatments: [fakeTreatment("J01", long), fakeTreatment("J02", "Fix the build")] });
    const cases = buildEvalCases(model, "short card");

    const results = runLocalChecks(cases);

    // The handover passes the 900-character budget.
    expect(results[0]).toEqual({ name: "handover", metric: "length_less_than", score: 1, passed: true });
    // The 70-character title fails one_line? No: it is one line, but fails length.
    expect(results[1]).toEqual({ name: "ticket:J01", metric: "one_line", score: 1, passed: true });
    expect(results[2]).toEqual({ name: "ticket:J01", metric: "length_less_than", score: 0, passed: false });
    // The short title passes both.
    expect(results[3]).toEqual({ name: "ticket:J02", metric: "one_line", score: 1, passed: true });
    expect(results[4]).toEqual({ name: "ticket:J02", metric: "length_less_than", score: 1, passed: true });
  });

  it("fails a multi-line title on one_line", () => {
    const model = fakeModel({ treatments: [fakeTreatment("J01", "first line\nsecond line")] });
    const results = runLocalChecks(buildEvalCases(model, "card"));
    expect(results[1]).toEqual({ name: "ticket:J01", metric: "one_line", score: 0, passed: false });
  });
});

describe("createFutureAgiEvaluator", () => {
  it("returns null unless both keys are set", () => {
    expect(createFutureAgiEvaluator({ env: {} })).toBeNull();
    expect(createFutureAgiEvaluator({ env: { FI_API_KEY: KEY } })).toBeNull();
    expect(createFutureAgiEvaluator({ env: { FI_SECRET_KEY: SECRET } })).toBeNull();
    expect(createFutureAgiEvaluator({ env: { FI_API_KEY: "  ", FI_SECRET_KEY: SECRET } })).toBeNull();
  });

  it("scores the handover case with the right metrics, inputs and timeout", async () => {
    const evaluator = recordingEvaluator({ Groundedness: 0.92, "Factual Accuracy": 0.88 });
    const futureAgi = createFutureAgiEvaluator({
      env: { FI_API_KEY: KEY, FI_SECRET_KEY: SECRET },
      evaluatorFactory: () => evaluator,
    });
    expect(futureAgi).not.toBeNull();

    const model = fakeModel({ treatments: [fakeTreatment("J01", "Fix the build")] });
    const results = await futureAgi?.runCloud(buildEvalCases(model, "the card text"));

    expect(results).toEqual([
      { name: "handover", metric: "Groundedness", score: 0.92, reason: "why Groundedness" },
      { name: "handover", metric: "Factual Accuracy", score: 0.88, reason: "why Factual Accuracy" },
    ]);
    expect(evaluator.calls.map((call) => call.metric)).toEqual(["Groundedness", "Factual Accuracy"]);
    for (const call of evaluator.calls) {
      expect(call.inputs).toEqual({
        response: ["the card text"],
        context: ["merged job J01: Fix the build\nquality gate: passed\ncommit: abc1234"],
      });
      expect(call.options).toEqual({ timeout: 60 });
    }
  });

  it("never lets a throwing evaluator throw or leak keys", async () => {
    const throwing: CloudEvaluator = {
      async evaluate() {
        throw new Error(`connection failed with key ${KEY} and secret ${SECRET}`);
      },
    };
    const futureAgi = createFutureAgiEvaluator({
      env: { FI_API_KEY: KEY, FI_SECRET_KEY: SECRET },
      evaluatorFactory: () => throwing,
    });
    const results = await futureAgi?.runCloud(buildEvalCases(fakeModel(), "card"));

    expect(results).toEqual([
      { name: "handover", metric: "Groundedness", score: null, reason: "not scored" },
      { name: "handover", metric: "Factual Accuracy", score: null, reason: "not scored" },
    ]);
    const serialized = JSON.stringify(results);
    expect(serialized).not.toContain(KEY);
    expect(serialized).not.toContain(SECRET);
  });

  it("cuts the reason to 160 characters", async () => {
    const verbose: CloudEvaluator = {
      async evaluate() {
        return { eval_results: [{ output: 0.5, reason: "r".repeat(300) }] };
      },
    };
    const futureAgi = createFutureAgiEvaluator({
      env: { FI_API_KEY: KEY, FI_SECRET_KEY: SECRET },
      evaluatorFactory: () => verbose,
    });
    const results = await futureAgi?.runCloud(buildEvalCases(fakeModel(), "card"));
    expect(results?.[0]?.reason).toHaveLength(160);
  });
});

describe("summarize", () => {
  it("reports the exact one-line text with scored, passed and lowest", () => {
    const ticketChecks = Array.from({ length: 6 }, (_, index) => ({
      name: `ticket:J0${index % 3}`,
      metric: index % 2 === 0 ? "one_line" : "length_less_than",
      score: 1,
      passed: true,
    }));
    const summary = summarize([
      { name: "handover", metric: "Groundedness", score: 0.92, reason: "grounded" },
      { name: "handover", metric: "Factual Accuracy", score: 0.88, reason: "accurate" },
      ...ticketChecks,
    ]);

    expect(summary).toEqual({
      scored: 2,
      passed: 6,
      lowest: 0.88,
      text: "Future AGI: handover grounded 0.92, facts 0.88, 6 of 6 offline checks passed",
    });
  });

  it("prints the no-keys example exactly", () => {
    const offlineChecks: ScoredResult[] = [
      { name: "handover", metric: "length_less_than", score: 1, passed: true },
      { name: "ticket:J01", metric: "one_line", score: 1, passed: true },
      { name: "ticket:J01", metric: "length_less_than", score: 1, passed: true },
      { name: "ticket:J02", metric: "one_line", score: 1, passed: true },
      { name: "ticket:J02", metric: "length_less_than", score: 0, passed: false },
    ];
    const summary = summarize(offlineChecks);

    expect(summary.text).toBe("Future AGI: 4 of 5 offline checks passed, cloud scores off (no Future AGI keys)");
  });

  it("prints the with-keys example exactly", () => {
    const offlineChecks: ScoredResult[] = [
      { name: "handover", metric: "length_less_than", score: 1, passed: true },
      { name: "ticket:J01", metric: "one_line", score: 1, passed: true },
      { name: "ticket:J01", metric: "length_less_than", score: 1, passed: true },
      { name: "ticket:J02", metric: "one_line", score: 1, passed: true },
      { name: "ticket:J02", metric: "length_less_than", score: 1, passed: true },
    ];
    const summary = summarize([
      { name: "handover", metric: "Groundedness", score: 0.92, reason: "grounded" },
      { name: "handover", metric: "Factual Accuracy", score: 0.88, reason: "accurate" },
      ...offlineChecks,
    ]);

    expect(summary.text).toBe("Future AGI: handover grounded 0.92, facts 0.88, 5 of 5 offline checks passed");
  });

  it("counts the handover local check as an offline check", () => {
    const summary = summarize([{ name: "handover", metric: "length_less_than", score: 1, passed: true }]);

    expect(summary.text).toBe("Future AGI: 1 of 1 offline checks passed, cloud scores off (no Future AGI keys)");
  });

  it("says cloud not scored when the cloud results all failed", () => {
    const summary = summarize([
      { name: "handover", metric: "Groundedness", score: null, reason: "not scored" },
      { name: "handover", metric: "Factual Accuracy", score: null, reason: "not scored" },
      { name: "handover", metric: "length_less_than", score: 1, passed: true },
    ]);

    expect(summary.text).toBe(
      "Future AGI: handover grounded not scored, facts not scored, 1 of 1 offline checks passed, cloud not scored",
    );
  });

  it("never leaves the text empty", () => {
    const batches: Array<readonly ScoredResult[]> = [
      [],
      [{ name: "handover", metric: "length_less_than", score: 1, passed: true }],
      [{ name: "handover", metric: "Groundedness", score: null, reason: "not scored" }],
      [
        { name: "handover", metric: "Groundedness", score: 0.9, reason: "grounded" },
        { name: "handover", metric: "Factual Accuracy", score: 0.8, reason: "accurate" },
      ],
    ];
    for (const batch of batches) {
      const text = summarize(batch).text;
      expect(text).not.toBe("Future AGI: ");
      expect(text.length).toBeGreaterThan("Future AGI: ".length);
    }
  });

  it("counts failures and keeps no key text anywhere", () => {
    const summary = summarize([
      { name: "handover", metric: "Groundedness", score: null, reason: "not scored" },
      { name: "ticket:J01", metric: "one_line", score: 1, passed: true },
      { name: "ticket:J01", metric: "length_less_than", score: 0, passed: false },
    ]);
    expect(summary.scored).toBe(0);
    expect(summary.passed).toBe(1);
    expect(summary.lowest).toBeNull();
    expect(summary.text).toBe("Future AGI: handover grounded not scored, 1 of 2 offline checks passed, cloud not scored");
    expect(JSON.stringify(summary)).not.toContain(KEY);
    expect(JSON.stringify(summary)).not.toContain(SECRET);
  });
});
