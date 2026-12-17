import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VERIFIER_AGENT,
  checkDoneCondition,
  parseLcovCoverage,
  verifyJob,
  type CommandOutcome,
  type CommandRunner,
  type DoneConditionContext,
  type Job,
  type VerificationResult,
} from "../../src/agents/verifier.js";
import { chooseBuildScript } from "../../src/agents/triage.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-verifier-"));
  previousOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega-home");
});

afterEach(async () => {
  if (previousOmegaHome === undefined) {
    delete process.env.OMEGA_HOME;
  } else {
    process.env.OMEGA_HOME = previousOmegaHome;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
});

// -- fixtures ----------------------------------------------------------------

const LCOV_REPORT = `TN:
SF:src/file1.ts
LF:100
LH:80
end_of_record
TN:
SF:src/file2.ts
LF:50
LH:45
end_of_record
`;

const LCOV_EMPTY = `TN:
SF:src/file1.ts
LF:0
LH:0
end_of_record
`;

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");

const NIGHT_ENV = {
  SONAR_TOKEN: "test-token",
  SONAR_ORGANIZATION: "test-org",
  SONAR_PROJECT_KEY_PATIENT: "test-org_request",
};

const SAMPLE_JOB: Job = {
  id: "J01",
  concern: "build",
  title: "Make npm run build exit 0",
  doneCondition: "npm run build exits 0",
  branch: "lazarus/job-J01",
  tirionPrompt: "prompt",
};

// -- fake runners ------------------------------------------------------------

/** A runner that records every command and answers from a keyed table. */
function fakeRunner(
  responses: Record<string, CommandOutcome>,
  calls: string[] = [],
): CommandRunner {
  return async (file, args) => {
    const key = [file, ...args].join(" ");
    calls.push(key);
    const outcome = responses[key];
    if (outcome === undefined) {
      throw new Error(`unexpected command: ${key}`);
    }
    return outcome;
  };
}

const PASSING_RESPONSES: Record<string, CommandOutcome> = {
  "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
  "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
};

const FAILING_BUILD_RESPONSES: Record<string, CommandOutcome> = {
  "npm run build": { exitCode: 1, stdout: "", stderr: "build error\n" },
  "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
};

const FAILING_TEST_RESPONSES: Record<string, CommandOutcome> = {
  "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
  "npm test -- --coverage": { exitCode: 1, stdout: "Tests  2 failed | 3 passed (5)\n", stderr: "" },
};

const NO_BUILD_SCRIPT_RESPONSES: Record<string, CommandOutcome> = {
  "npm run test": { exitCode: 0, stdout: "built via test script\n", stderr: "" },
  "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
};

async function writeWorktree(withBuildScript = true, withLcov = true): Promise<string> {
  const worktreePath = path.join(tmpDir, "worktrees", "J01");
  await fs.mkdir(worktreePath, { recursive: true });

  if (withBuildScript) {
    await fs.writeFile(
      path.join(worktreePath, "package.json"),
      JSON.stringify({ name: "patient", scripts: { build: "true", test: "vitest run" } }),
      "utf8",
    );
  } else {
    await fs.writeFile(
      path.join(worktreePath, "package.json"),
      JSON.stringify({ name: "patient", scripts: { test: "vitest run" } }),
      "utf8",
    );
  }

  if (withLcov) {
    const coverageDir = path.join(worktreePath, "coverage");
    await fs.mkdir(coverageDir, { recursive: true });
    await fs.writeFile(path.join(coverageDir, "lcov.info"), LCOV_REPORT, "utf8");
  }

  return worktreePath;
}

function openCheckpoints() {
  return CheckpointStore.open({
    statePath: path.join(tmpDir, "state", "night.json"),
    runId: "night-test",
    now: FIXED_NOW,
    onRecoveryIssue: () => {},
  });
}

function openLogger() {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

// -- parseLcovCoverage -------------------------------------------------------

describe("parseLcovCoverage", () => {
  it("computes line coverage percentage from LF and LH totals", () => {
    const result = parseLcovCoverage(LCOV_REPORT);
    expect(result.linesFound).toBe(150);
    expect(result.linesHit).toBe(125);
    expect(result.percentage).toBe(83.33);
  });

  it("returns 0 when no lines are found", () => {
    const result = parseLcovCoverage(LCOV_EMPTY);
    expect(result.linesFound).toBe(0);
    expect(result.linesHit).toBe(0);
    expect(result.percentage).toBe(0);
  });

  it("handles empty report", () => {
    const result = parseLcovCoverage("");
    expect(result.linesFound).toBe(0);
    expect(result.linesHit).toBe(0);
    expect(result.percentage).toBe(0);
  });

  it("rounds percentage to two decimal places", () => {
    const report = `SF:src/file.ts
LF:3
LH:1
end_of_record
`;
    const result = parseLcovCoverage(report);
    expect(result.percentage).toBe(33.33);
  });
});

// -- checkDoneCondition ------------------------------------------------------

describe("checkDoneCondition", () => {
  let baseContext: DoneConditionContext;

  beforeEach(() => {
    baseContext = {
      build: { command: "npm run build", exitCode: 0, ok: true },
      tests: { command: "npm test -- --coverage", exitCode: 0, passed: 5, failed: 0, coverage: 80 },
      worktreePath: "/fake/worktree",
      runner: fakeRunner({}),
      env: NIGHT_ENV,
    };
  });

  it("passes when test counts match the condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("fails when passed count does not match", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 10 passing and 0 failing" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("reported 5 passing and 0 failing; expected 10 passing and 0 failing");
  });

  it("fails when failed count does not match", async () => {
    const context: DoneConditionContext = { ...baseContext, tests: { ...baseContext.tests, failed: 2, passed: 3 } };
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 3 passing and 0 failing" };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("expected 3 passing and 0 failing");
  });

  it("fails when npm test exit code is non-zero", async () => {
    const context: DoneConditionContext = { ...baseContext, tests: { ...baseContext.tests, exitCode: 1 } };
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("exited with code 1");
  });

  it("checks npm audit condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm audit reports no advisories for tough-cookie" };
    const runner = fakeRunner({
      "npm audit --json": {
        exitCode: 0,
        stdout: JSON.stringify({ vulnerabilities: { "form-data": { severity: "high", via: [{ source: 1 }] } } }),
        stderr: "",
      },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("fails npm audit condition when advisory still exists", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm audit reports no advisories for tough-cookie" };
    const runner = fakeRunner({
      "npm audit --json": {
        exitCode: 0,
        stdout: JSON.stringify({ vulnerabilities: { "tough-cookie": { severity: "high", via: [{ source: 1 }] } } }),
        stderr: "",
      },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("still reports an advisory for tough-cookie");
  });

  it("checks npm outdated condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm outdated no longer lists uuid" };
    const runner = fakeRunner({
      "npm outdated --json": { exitCode: 0, stdout: JSON.stringify({ "form-data": { current: "4.0.0" } }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("fails npm outdated condition when package still listed", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm outdated no longer lists uuid" };
    const runner = fakeRunner({
      "npm outdated --json": { exitCode: 1, stdout: JSON.stringify({ uuid: { current: "3.4.0", wanted: "3.4.0", latest: "11.1.0" } }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("still lists uuid");
  });

  it("checks SonarQube metrics condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 bugs for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "bugs", value: "0" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("fails SonarQube condition when metric is non-zero", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 bugs for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "bugs", value: "3" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube reports 3 bugs");
  });

  it("handles 'npm test exits 0' condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(true);
  });

  it("fails 'npm test exits 0' when exit code non-zero", async () => {
    const context: DoneConditionContext = { ...baseContext, tests: { ...baseContext.tests, exitCode: 1 } };
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0" };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
  });

  it("handles 'npm ci exits 0' condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm ci exits 0" };
    const runner = fakeRunner({ "npm ci": { exitCode: 0, stdout: "", stderr: "" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles generic 'command exits 0' condition for build command", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm run build exits 0" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(true);
  });

  it("handles generic 'npm run script exits 0' condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm run lint exits 0" };
    const runner = fakeRunner({ "npm run lint": { exitCode: 0, stdout: "", stderr: "" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("fails unknown condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "some unknown condition" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("no deterministic checker");
  });
});

// -- verifyJob ---------------------------------------------------------------

describe("verifyJob", () => {
  it("passes when build, tests and done condition all succeed", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner(PASSING_RESPONSES, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(result.passed).toBe(true);
    expect(result.build.ok).toBe(true);
    expect(result.tests.exitCode).toBe(0);
    expect(result.tests.passed).toBe(5);
    expect(result.tests.failed).toBe(0);
    expect(result.coverage).toBe(83.33);
    expect(result.doneCondition.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(calls).toEqual(["npm run build", "npm test -- --coverage"]);

    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line) as { event: string; job?: string });
    expect(events.some((e) => e.event === "tests.result" && e.job === "J01")).toBe(true);
  });

  it("fails when build fails", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner(FAILING_BUILD_RESPONSES, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.build.ok).toBe(false);
    expect(result.reasons.some((r) => r.includes("exited with code 1"))).toBe(true);
    expect(calls).toEqual(["npm run build", "npm test -- --coverage"]);

    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line) as { event: string; job?: string });
    expect(events.some((e) => e.event === "job.rejected" && e.job === "J01")).toBe(true);
  });

  it("fails when tests fail", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner(FAILING_TEST_RESPONSES, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.tests.exitCode).toBe(1);
    expect(result.tests.failed).toBe(2);
    expect(result.reasons.some((r) => r.includes("exited with code 1"))).toBe(true);
  });

  it("fails when no build script exists (falls back to test script)", async () => {
    const worktreePath = await writeWorktree(false, true);
    const calls: string[] = [];
    const runner = fakeRunner(NO_BUILD_SCRIPT_RESPONSES, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    // chooseBuildScript falls back to 'test' script when no 'build' script exists
    expect(result.build.command).toBe("npm run test");
    expect(result.build.ok).toBe(true); // test script succeeds
    // The done condition still fails because we expect 'npm run build exits 0'
    expect(result.doneCondition.passed).toBe(false);
  });

  it("fails when coverage report is missing", async () => {
    const worktreePath = await writeWorktree(true, false);
    const calls: string[] = [];
    const runner = fakeRunner(PASSING_RESPONSES, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.coverage).toBeNull();
    expect(result.reasons.some((r) => r.includes("coverage report was not found"))).toBe(true);
  });

  it("fails when done condition is not met", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner(PASSING_RESPONSES, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 10 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.doneCondition.passed).toBe(false);
    expect(result.reasons.some((r) => r.includes("expected 10 passing"))).toBe(true);
  });

  it("resumes without re-verifying when checkpoint already done", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    const logger = openLogger();

    // First run
    await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    // Second run with empty runner (would fail if it tried to run)
    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({}), // would throw if called
      logger,
      checkpoints: await openCheckpoints(),
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(result.jobId).toBe("J01");
  });

  it("records tests.result event with the full verification result", async () => {
    const worktreePath = await writeWorktree(true, true);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const testsResult = events.find((e) => e.event === "tests.result");
    expect(testsResult).toBeDefined();
    expect(testsResult.detail.jobId).toBe("J01");
    expect(testsResult.detail.status).toBe("passed");
    expect(testsResult.detail.build.ok).toBe(true);
    expect(testsResult.detail.tests.passed).toBe(5);
  });
});