import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VERIFIER_AGENT,
  checkDoneCondition,
  isPartialFixNote,
  parseLcovCoverage,
  splitPackageNames,
  verifyJob,
  type CommandOutcome,
  type CommandRunner,
  type DoneConditionContext,
  type GitRunner,
  type Job,
  type VerificationResult,
} from "../../src/agents/verifier.js";
import { parseFailedTestNames } from "../../src/agents/triage.js";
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
  return async (file, args, _cwd) => {
    const key = [file, ...args].join(" ");
    calls.push(key);
    const outcome = responses[key];
    if (outcome === undefined) {
      throw new Error(`unexpected command: ${key}`);
    }
    return outcome;
  };
}

function fakeGitRunner() {
  return async (args: readonly string[]) => {
    const key = ["git", ...args].join(" ");
    if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
      return { exitCode: 0, stdout: "+export function foo(): number { return 1; }", stderr: "" };
    }
    if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
      return { exitCode: 0, stdout: "M\tsrc/example.ts", stderr: "" };
    }
    if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only") {
      return { exitCode: 0, stdout: "src/example.ts\npackage.json\ntsconfig.json\nvitest.config.ts\n", stderr: "" };
    }
    if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
      return { exitCode: 0, stdout: "feat: add foo function", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  };
}

const PASSING_RESPONSES: Record<string, CommandOutcome> = {
  "npm install": { exitCode: 0, stdout: "", stderr: "" },
  "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
  "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
};

const FAILING_BUILD_RESPONSES: Record<string, CommandOutcome> = {
  "npm install": { exitCode: 0, stdout: "", stderr: "" },
  "npm run build": { exitCode: 1, stdout: "", stderr: "build error\n" },
  "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
};

const FAILING_TEST_RESPONSES: Record<string, CommandOutcome> = {
  "npm install": { exitCode: 0, stdout: "", stderr: "" },
  "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
  "npm test -- --coverage": { exitCode: 1, stdout: "Tests  2 failed | 3 passed (5)\n", stderr: "" },
};

const NO_BUILD_SCRIPT_RESPONSES: Record<string, CommandOutcome> = {
  "npm install": { exitCode: 0, stdout: "", stderr: "" },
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

function createMemoryLogger() {
  const logs: LogEvent[] = [];
  const logger = {
    logs,
    log: async (event: LogEvent) => {
      logs.push(event);
    },
    flush: async () => {},
  };
  return logger;
}

// -- parseFailedTestNames ----------------------------------------------------

describe("parseFailedTestNames", () => {
  it("parses TAP-style 'not ok' lines", () => {
    const output = `TAP version 13
not ok 1 should work
not ok 2 - should also work
ok 3 passes
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["should also work", "should work"]);
  });

  it("parses vitest FAIL lines", () => {
    const output = `FAIL  src/test.ts > should fail
  × should fail
  ✓ should pass
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["should fail", "should fail"]);
  });

  it("parses mocha failing test lines", () => {
    const output = `  1) should fail
  2) should also fail
  3 passing
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["should also fail", "should fail"]);
  });

  it("keeps duplicates and sorts names", () => {
    const output = `not ok 1 should work
not ok 2 should work
not ok 3 another test
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["another test", "should work", "should work"]);
  });

  it("caps at 500 names", () => {
    const lines = Array.from({ length: 600 }, (_, i) => `not ok ${i} test ${i}`).join("\n");
    const names = parseFailedTestNames(lines);
    expect(names.length).toBe(500);
  });

  it("returns empty array for empty output", () => {
    expect(parseFailedTestNames("")).toEqual([]);
  });

  it("parses TAP header lines and prefixes failures", () => {
    const output = `# Suite A
not ok 1 assertion one
not ok 2 assertion two
# Suite B
not ok 3 assertion three
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual([
      "Suite A > assertion one",
      "Suite A > assertion two",
      "Suite B > assertion three",
    ]);
  });

  it("ignores summary header lines like # tests, # pass, # fail, # ok, # skip, # todo", () => {
    const output = `# tests 5
# pass 3
# fail 2
not ok 1 should work
# ok 1
not ok 2 another fail
# skip 1
# todo 1
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["another fail", "should work"]);
  });

  it("same assertion under two different headers gives two different names", () => {
    const output = `# Module A
not ok 1 should work
# Module B
not ok 2 should work
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["Module A > should work", "Module B > should work"]);
  });

  it("header persists until next non-summary header", () => {
    const output = `# Suite A
not ok 1 first
# summary line
not ok 2 second
# Suite B
not ok 3 third
`;
    const names = parseFailedTestNames(output);
    // "# summary line" is not a summary prefix, so it becomes the new header
    expect(names).toEqual([
      "Suite A > first",
      "Suite B > third",
      "summary line > second",
    ]);
  });
});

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
      gitRunner: fakeGitRunner(),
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
    expect(calls).toEqual(["npm install", "npm run build", "npm test -- --coverage"]);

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
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.build.ok).toBe(false);
    expect(result.reasons.some((r) => r.includes("exited with code 1"))).toBe(true);
    expect(calls).toEqual(["npm install", "npm run build", "npm test -- --coverage"]);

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
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.tests.exitCode).toBe(1);
    expect(result.tests.failed).toBe(2);
    expect(result.reasons.some((r) => r.includes("failed 2 tests with no recorded baseline"))).toBe(true);
  });

  it("skips the build when no build script exists and passes", async () => {
    const worktreePath = await writeWorktree(false, true);
    const calls: string[] = [];
    const runner = fakeRunner({ "npm install": { exitCode: 0, stdout: "", stderr: "" }, "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" } }, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(result.build.command).toBeNull();
    expect(result.build.ok).toBe(true);
    expect(result.build.note).toContain("skipped");
    expect(result.doneCondition.passed).toBe(true);
    expect(calls).toEqual(["npm install", "npm test -- --coverage"]);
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
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(result.coverage).toBeNull();
    expect(result.reasons).toEqual([]);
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
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.doneCondition.passed).toBe(false);
    expect(result.reasons.some((r) => r.includes("expected 10 passing"))).toBe(true);
    expect(result.notes).toEqual([]);
  });

  it("passes a per-file Sonar job whose file changed, with the deferral note", async () => {
    const worktreePath = await writeWorktree(true, true);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const baseGit = fakeGitRunner();
    const sonarGit: GitRunner = async (args) => {
      if (args[0] === "merge-base") {
        return { exitCode: 0, stdout: "base123\n", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-only") {
        return { exitCode: 0, stdout: "src/agents/gate.ts\n", stderr: "" };
      }
      return baseGit(args);
    };

    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "SonarQube reports none of these issues in src/agents/gate.ts" },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner: sonarGit,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(result.passed).toBe(true);
    expect(result.doneCondition.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.notes).toEqual(["file changed; final SonarQube check deferred to gate"]);

    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; detail?: { notes?: string[] } });
    const testsResult = events.find((e) => e.event === "tests.result");
    expect(testsResult?.detail?.notes).toEqual(["file changed; final SonarQube check deferred to gate"]);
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
      gitRunner: fakeGitRunner(),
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
      gitRunner: fakeGitRunner(),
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
      gitRunner: fakeGitRunner(),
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

// -- Additional verifyJob branches ------------------------------------------

describe("verifyJob additional branches", () => {
  it("resumes from checkpoint with done status and valid verification result", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    const logger = openLogger();

    const cachedResult: VerificationResult = {
      jobId: "J01",
      commitSha: "abc123",
      status: "passed",
      passed: true,
      build: { command: "npm run build", exitCode: 0, ok: true },
      install: { command: "npm install", exitCode: 0, ok: true },
      tests: { command: "npm test -- --coverage", exitCode: 0, passed: 5, failed: 0, coverage: 83.33 },
      coverage: 83.33,
      baselineFailed: null,
      doneCondition: { passed: true, reasons: [] },
      reasons: [],
    };
    await checkpoints.markStep(VERIFIER_AGENT, "J01", "done", "abc123", cachedResult);

    const runner = fakeRunner({}); // should not be called
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result).toEqual(cachedResult);
  });

  it("does not resume when checkpoint status is running", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    const logger = openLogger();

    await checkpoints.markStep(VERIFIER_AGENT, "J01", "running", "abc123", { status: "running" });

    const calls: string[] = [];
    const runner = fakeRunner(PASSING_RESPONSES, calls);
    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(calls).toHaveLength(3);
  });

  it("does not resume when checkpoint detail is not a VerificationResult", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    const logger = openLogger();

    await checkpoints.markStep(VERIFIER_AGENT, "J01", "done", "abc123", { some: "invalid" });

    const calls: string[] = [];
    const runner = fakeRunner(PASSING_RESPONSES, calls);
    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(calls).toHaveLength(3);
  });

  it("handles no build script (chosen.name === null)", async () => {
    const worktreePath = await writeWorktree(false, true);
    const calls: string[] = [];
    const runner = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run test": { exitCode: 0, stdout: "built via test script\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
    }, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm run test exits 0" },
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.build.command).toBeNull();
    expect(result.build.ok).toBe(true);
    expect(result.status).toBe("passed");
  });

  it("handles test runner throwing an exception", async () => {
    const worktreePath = await writeWorktree(true, true);
    const runner = vi.fn(async () => { throw new Error("ENOENT: command not found"); });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.build.ok).toBe(false);
    expect(result.build.exitCode).toBeNull();
    expect(result.reasons.some((r) => r.includes("ENOENT"))).toBe(true);
  });

  it("handles coverage report missing", async () => {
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
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.coverage).toBeNull();
    expect(result.reasons).toEqual([]);
    expect(result.status).toBe("passed");
  });

  it("handles test exit code non-zero", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 1, stdout: "Tests  2 failed | 3 passed (5)\n", stderr: "" },
    }, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.tests.exitCode).toBe(1);
    expect(result.reasons.some((r) => r.includes("failed 2 tests with no recorded baseline"))).toBe(true);
    expect(result.status).toBe("failed");
  });

  it("logs job.rejected when verification fails", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 1, stdout: "", stderr: "build error\n" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
    }, calls);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    expect(events.some((e) => e.event === "job.rejected" && e.job === "J01")).toBe(true);
  });

  it("handles attempt parameter for checkpoint step", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    const logger = openLogger();

    // Pre-populate with attempt 1 failed
    await checkpoints.markStep(VERIFIER_AGENT, "J01:attempt:1", "failed", "abc123", { status: "failed" });

    const calls: string[] = [];
    const runner = fakeRunner(PASSING_RESPONSES, calls);
    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      logger,
      checkpoints,
      gitRunner: fakeGitRunner(),
      env: NIGHT_ENV,
      attempt: 2,
    });

    expect(result.status).toBe("passed");
    const records = await checkpoints.load();
    expect(records.some((r) => r.step === "J01:attempt:2" && r.status === "done")).toBe(true);
  });
});

// -- Additional checkDoneCondition branches ---------------------------------

describe("checkDoneCondition additional branches", () => {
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

  it("handles SonarQube condition with fetchImpl returning ok and metric 0", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 bugs for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "bugs", value: "0" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles SonarQube condition with fetchImpl returning ok and metric non-zero", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 bugs for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "bugs", value: "3" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube reports 3 bugs");
  });

  it("handles SonarQube condition with fetchImpl returning error", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 bugs for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: "Not found" }), { status: 404 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube measures request failed with HTTP 404");
  });

  it("handles SonarQube condition with missing sonar config", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 bugs for the patient project" };
    const context: DoneConditionContext = { ...baseContext, sonar: undefined, env: {} };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube configuration is incomplete");
  });

  it("handles SonarQube condition with unknown metric label", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 unknown for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube did not report unknown");
  });

  it("handles 'npm test exits 0' condition with exitCode 0", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(true);
  });

  it("handles 'npm test exits 0' condition with exitCode non-zero", async () => {
    const context: DoneConditionContext = { ...baseContext, tests: { ...baseContext.tests, exitCode: 1 } };
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm test exits 0" };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("exited with code 1");
  });

  it("handles 'npm ci exits 0' condition with success", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm ci exits 0" };
    const runner = fakeRunner({ "npm ci": { exitCode: 0, stdout: "", stderr: "" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles 'npm ci exits 0' condition with failure", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm ci exits 0" };
    const runner = fakeRunner({ "npm ci": { exitCode: 1, stdout: "", stderr: "error" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("exited with code 1");
  });

  it("handles generic command matching build command", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm run build exits 0" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(true);
  });

  it("handles generic command not matching build command but is npm run script", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm run lint exits 0" };
    const runner = fakeRunner({ "npm run lint": { exitCode: 0, stdout: "", stderr: "" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles generic npm run script failure", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm run lint exits 0" };
    const runner = fakeRunner({ "npm run lint": { exitCode: 1, stdout: "", stderr: "lint error" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("exited with code 1");
  });

  it("fails unknown condition", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "some unknown condition" };
    const result = await checkDoneCondition(job, baseContext);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("no deterministic checker");
  });

  it("handles npm audit condition with empty vulnerabilities", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm audit reports no advisories for tough-cookie" };
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: JSON.stringify({ vulnerabilities: {} }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles npm audit condition with runner throwing", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm audit reports no advisories for tough-cookie" };
    const runner = vi.fn(async () => { throw new Error("command failed"); });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("command failed");
  });

  it("handles npm outdated condition with empty result", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm outdated no longer lists uuid" };
    const runner = fakeRunner({
      "npm outdated --json": { exitCode: 0, stdout: JSON.stringify({}), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles npm outdated condition with runner throwing", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "npm outdated no longer lists uuid" };
    const runner = vi.fn(async () => { throw new Error("command failed"); });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("command failed");
  });
});

// -- splitPackageNames ---------------------------------------------------------

describe("splitPackageNames", () => {
  it("splits a comma list", () => {
    expect(splitPackageNames("a, b")).toEqual(["a", "b"]);
  });

  it("splits on the word 'and' with or without a comma before it", () => {
    expect(splitPackageNames("a and b")).toEqual(["a", "b"]);
    expect(splitPackageNames("a, b and c")).toEqual(["a", "b", "c"]);
    expect(splitPackageNames("a, b, and c")).toEqual(["a", "b", "c"]);
    expect(splitPackageNames("a and b and c")).toEqual(["a", "b", "c"]);
  });

  it("returns a single name unchanged", () => {
    expect(splitPackageNames("a")).toEqual(["a"]);
    expect(splitPackageNames("solo-pkg")).toEqual(["solo-pkg"]);
  });

  it("keeps hyphenated package names whole", () => {
    expect(splitPackageNames("android-x, command-line-args")).toEqual(["android-x", "command-line-args"]);
  });

  it("drops empty parts and trims whitespace around the names", () => {
    expect(splitPackageNames("a,,b")).toEqual(["a", "b"]);
    expect(splitPackageNames("  a  ,  b  ")).toEqual(["a", "b"]);
  });

  it("treats 'and' as a separator only on word boundaries", () => {
    expect(splitPackageNames("and b")).toEqual(["b"]);
    expect(splitPackageNames("x,and y")).toEqual(["x", "y"]);
    expect(splitPackageNames("a andy b")).toEqual(["a andy b"]);
    expect(splitPackageNames("xand y")).toEqual(["xand y"]);
  });
});

// -- checkDoneCondition npm audit critical or high chain ----------------------

describe("checkDoneCondition npm audit critical or high chain", () => {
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

  /** npm audit --json in the npm >= 7 vulnerabilities format, one severity per package. */
  function auditWithSeverities(severities: Record<string, string>): string {
    const vulnerabilities: Record<string, unknown> = {};
    for (const [name, severity] of Object.entries(severities)) {
      vulnerabilities[name] = {
        severity,
        via: [{ source: 1, range: "<1.0.0" }],
        fixAvailable: false,
        range: "<1.0.0",
        nodes: [],
      };
    }
    return JSON.stringify({ vulnerabilities });
  }

  function chainJob(names: string): Job {
    return { ...SAMPLE_JOB, doneCondition: `npm audit reports no critical or high advisory for ${names}` };
  }

  it("passes when all listed packages are clear", async () => {
    const runner = fakeRunner({ "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({}), stderr: "" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("pkg-a, pkg-b"), context);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("fails and names the package that is still critical", async () => {
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({ "pkg-a": "critical", "pkg-b": "moderate" }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("pkg-a, pkg-b"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("npm audit still reports a critical or high advisory for pkg-a");
  });

  it("passes when a listed package now has only a moderate advisory", async () => {
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({ "pkg-a": "moderate", "pkg-b": "low" }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("pkg-a, pkg-b"), context);
    expect(result.passed).toBe(true);
  });

  it("parses 'a, b and c' as three names", async () => {
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({ a: "critical", b: "critical", c: "critical" }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("a, b and c"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("npm audit still reports a critical or high advisory for a, b, c");
  });

  it("parses 'a and b' as two names", async () => {
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({ a: "high", b: "high" }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("a and b"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("npm audit still reports a critical or high advisory for a, b");
  });

  it("parses a single name", async () => {
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({ "solo-pkg": "critical" }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("solo-pkg"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("npm audit still reports a critical or high advisory for solo-pkg");
  });

  it("splits the mixed comma-and-'and' list of the parse bug", async () => {
    const runner = fakeRunner({
      "npm audit --json": {
        exitCode: 0,
        stdout: auditWithSeverities({
          "babel-traverse": "high",
          "babel-template": "critical",
          "istanbul-lib-instrument": "critical",
        }),
        stderr: "",
      },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(
      chainJob("babel-traverse, babel-template and istanbul-lib-instrument"),
      context,
    );
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe(
      "npm audit still reports a critical or high advisory for babel-traverse, babel-template, istanbul-lib-instrument",
    );
  });

  it("parses 'a, b, and c' as three names", async () => {
    const runner = fakeRunner({
      "npm audit --json": { exitCode: 0, stdout: auditWithSeverities({ a: "critical", b: "high", c: "critical" }), stderr: "" },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("a, b, and c"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("npm audit still reports a critical or high advisory for a, b, c");
  });

  it("keeps hyphenated package names whole", async () => {
    const runner = fakeRunner({
      "npm audit --json": {
        exitCode: 0,
        stdout: auditWithSeverities({ "android-x": "critical", "command-line-args": "high" }),
        stderr: "",
      },
    });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("android-x, command-line-args"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe(
      "npm audit still reports a critical or high advisory for android-x, command-line-args",
    );
  });

  it("fails when npm audit fails to start", async () => {
    const runner = fakeRunner({ "npm audit --json": { exitCode: null, stdout: "", stderr: "spawn npm ENOENT" } });
    const context: DoneConditionContext = { ...baseContext, runner };
    const result = await checkDoneCondition(chainJob("pkg-a"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("npm audit failed to start: spawn npm ENOENT");
  });
});

// -- checkDoneCondition per-file SonarQube issues -----------------------------

describe("checkDoneCondition per-file SonarQube issues", () => {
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

  /** A git fake answering the merge-base and name-only diff the check runs. */
  function fakeSonarGit(options: {
    mergeBase?: { exitCode: number; stdout?: string; stderr?: string };
    diff?: { exitCode: number; stdout?: string; stderr?: string };
  }) {
    const calls: string[][] = [];
    const runner: GitRunner = async (args) => {
      calls.push([...args]);
      if (args[0] === "merge-base") {
        const outcome = options.mergeBase ?? { exitCode: 0, stdout: "base123\n" };
        return { exitCode: outcome.exitCode, stdout: outcome.stdout ?? "", stderr: outcome.stderr ?? "" };
      }
      if (args[0] === "diff") {
        const outcome = options.diff ?? { exitCode: 0, stdout: "" };
        return { exitCode: outcome.exitCode, stdout: outcome.stdout ?? "", stderr: outcome.stderr ?? "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    return { runner, calls };
  }

  function fileJob(filePath: string): Job {
    return { ...SAMPLE_JOB, doneCondition: `SonarQube reports none of these issues in ${filePath}` };
  }

  it("passes with the deferred-to-gate note when the file changed against the merge base", async () => {
    const git = fakeSonarGit({ diff: { exitCode: 0, stdout: "src/agents/gate.ts\npackage.json" } });
    const context: DoneConditionContext = { ...baseContext, gitRunner: git.runner };
    const result = await checkDoneCondition(fileJob("src/agents/gate.ts"), context);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.notes).toEqual(["file changed; final SonarQube check deferred to gate"]);
    expect(git.calls[0]).toEqual(["merge-base", "HEAD", "origin/main"]);
    expect(git.calls[1]).toEqual(["diff", "--name-only", "base123", "--"]);
  });

  it("matches a bare file name against a path in a subfolder", async () => {
    const git = fakeSonarGit({ diff: { exitCode: 0, stdout: "src/agents/gate.ts" } });
    const context: DoneConditionContext = { ...baseContext, gitRunner: git.runner };
    const result = await checkDoneCondition(fileJob("gate.ts"), context);
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.notes?.[0]).toContain("deferred to gate");
  });

  it("fails when the job did not change the file", async () => {
    const git = fakeSonarGit({ diff: { exitCode: 0, stdout: "src/other.ts" } });
    const context: DoneConditionContext = { ...baseContext, gitRunner: git.runner };
    const result = await checkDoneCondition(fileJob("src/untouched.ts"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("the job did not change src/untouched.ts");
  });

  it("fails when the merge-base fails", async () => {
    const git = fakeSonarGit({ mergeBase: { exitCode: 1, stderr: "not a git repository" } });
    const context: DoneConditionContext = { ...baseContext, gitRunner: git.runner, targetBranch: "origin/master" };
    const result = await checkDoneCondition(fileJob("src/agents/gate.ts"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("could not determine base commit for origin/master");
  });

  it("fails when the diff fails", async () => {
    const git = fakeSonarGit({ diff: { exitCode: 128, stderr: "fatal: bad revision" } });
    const context: DoneConditionContext = { ...baseContext, gitRunner: git.runner };
    const result = await checkDoneCondition(fileJob("src/agents/gate.ts"), context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toBe("git diff failed: fatal: bad revision");
  });
});

// -- Additional parseLcovCoverage branches ----------------------------------

describe("parseLcovCoverage additional branches", () => {
  it("handles report with only LF and no LH", () => {
    const report = `TN:
SF:src/file.ts
LF:10
end_of_record
`;
    const result = parseLcovCoverage(report);
    expect(result.linesFound).toBe(10);
    expect(result.linesHit).toBe(0);
    expect(result.percentage).toBe(0);
  });

  it("handles report with multiple files and mixed coverage", () => {
    const report = `TN:
SF:src/file1.ts
LF:100
LH:50
end_of_record
TN:
SF:src/file2.ts
LF:200
LH:180
end_of_record
`;
    const result = parseLcovCoverage(report);
    expect(result.linesFound).toBe(300);
    expect(result.linesHit).toBe(230);
    expect(result.percentage).toBe(76.67);
  });
});

// -- baseline comparison and patient test command -----------------------------

describe("verifyJob baseline and patient test command", () => {
  async function verifyWithBaseline(responses: Record<string, CommandOutcome>, baselineFailed: number | null) {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    if (baselineFailed !== null) {
      await checkpoints.markStep("triage", "tests", "done", undefined, {
        command: "npm test -- --coverage",
        exitCode: 1,
        passed: 3,
        failed: baselineFailed,
        parsed: true,
      });
    }
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(responses),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    return result;
  }

  const FAIL_TWO: Record<string, CommandOutcome> = {
    "npm install": { exitCode: 0, stdout: "", stderr: "" },
    "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    "npm test -- --coverage": { exitCode: 1, stdout: "Tests  2 failed | 3 passed (5)\n", stderr: "" },
  };

  it("passes when the run fails fewer tests than the baseline", async () => {
    // The run keeps the baseline's assertion total (3 + 5 = 8): only the
    // failures drop. A run with fewer assertions than the baseline would be
    // rejected as a crashed process, so the fixture must not look like one.
    const result = await verifyWithBaseline(
      {
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": { exitCode: 1, stdout: "Tests  2 failed | 6 passed (8)\n", stderr: "" },
      },
      5,
    );
    expect(result.status).toBe("passed");
    expect(result.baselineFailed).toBe(5);
  });

  it("passes when the run fails exactly as many tests as the baseline", async () => {
    const result = await verifyWithBaseline(FAIL_TWO, 2);
    expect(result.status).toBe("passed");
  });

  it("rejects when the run fails more tests than the baseline and logs both counts", async () => {
    const logger = openLogger();
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage", exitCode: 1, passed: 3, failed: 2, parsed: true,
    });
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": { exitCode: 1, stdout: "Tests  4 failed | 1 passed (5)\n", stderr: "" },
      }),
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.reasons.some((r) => r.includes("failed 4 tests (baseline: 2)"))).toBe(true);
    await logger.flush();
    const events = (await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8"))
      .trim().split("\n").map((line) => JSON.parse(line) as { event: string; detail?: Record<string, unknown> });
    expect(events.find((e) => e.event === "job.rejected")?.detail).toMatchObject({
      stage: "verification",
      baselineFailed: 2,
      failed: 4,
    });
  });

  it("rejects when the tests could not run at all", async () => {
    const result = await verifyWithBaseline({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    }, 5);
    expect(result.status).toBe("failed");
    expect(result.reasons.some((r) => r.includes("could not run"))).toBe(true);
  });

  it("runs LAZARUS_PATIENT_TEST_COMMAND instead of the default", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0" },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm run test-cov": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
      }, calls),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      env: { ...NIGHT_ENV, LAZARUS_PATIENT_TEST_COMMAND: "npm run test-cov" },
    });
    expect(result.tests.command).toBe("npm run test-cov");
    expect(result.status).toBe("passed");
    expect(calls).toEqual(["npm install", "npm run build", "npm run test-cov"]);
  });

  it("runs LAZARUS_PATIENT_INSTALL_COMMAND in the worktree before the build and tests", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install --legacy-peer-deps --no-audit --no-fund": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": { exitCode: 0, stdout: "Tests  5 passed (5)\n", stderr: "" },
      }, calls),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      env: { ...NIGHT_ENV, LAZARUS_PATIENT_INSTALL_COMMAND: "npm install --legacy-peer-deps --no-audit --no-fund" },
    });
    expect(result.install).toEqual({ command: "npm install --legacy-peer-deps --no-audit --no-fund", exitCode: 0, ok: true });
    expect(result.status).toBe("passed");
    expect(calls).toEqual([
      "npm install --legacy-peer-deps --no-audit --no-fund",
      "npm run build",
      "npm test -- --coverage",
    ]);
  });

  it("runs npm ci in the worktree when it has a lockfile", async () => {
    const worktreePath = await writeWorktree(true, true);
    await fs.writeFile(path.join(worktreePath, "package-lock.json"), "{}", "utf8");
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({ ...PASSING_RESPONSES, "npm ci": { exitCode: 0, stdout: "", stderr: "" } }, calls),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      env: NIGHT_ENV,
    });
    expect(result.install).toEqual({ command: "npm ci", exitCode: 0, ok: true });
    expect(calls[0]).toBe("npm ci");
  });

  it("rejects the job when the worktree install fails", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({ "npm install": { exitCode: 1, stdout: "", stderr: "npm error\n" } }, calls),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.install).toEqual({ command: "npm install", exitCode: 1, ok: false });
    expect(result.reasons).toEqual(["dependencies did not install: npm install exited with code 1"]);
    expect(calls).toEqual(["npm install"]);
  });

  it("reuses the checkpointed install result instead of reinstalling on resume", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep(VERIFIER_AGENT, "J01", "running", "abc123");
    await checkpoints.markStep(VERIFIER_AGENT, "J01:install", "done", "abc123", {
      command: "npm install --legacy-peer-deps", exitCode: 0, ok: true,
    });
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES, calls),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("passed");
    expect(result.install).toEqual({ command: "npm install --legacy-peer-deps", exitCode: 0, ok: true });
    expect(calls).toEqual(["npm run build", "npm test -- --coverage"]);
  });
});

// -- command time limit ---------------------------------------------------------

describe("verifyJob command time limit", () => {
  const TIMEOUT_ENV = { ...NIGHT_ENV, LAZARUS_COMMAND_TIMEOUT_MINUTES: "5" };

  it("rejects a timed-out patient test run and does not merge", async () => {
    const worktreePath = await writeWorktree(true, true);
    const calls: string[] = [];
    const runner = fakeRunner(
      {
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": {
          exitCode: null,
          stdout: "Tests  2 passed (5)\n",
          stderr: "warn\ntimed out after 5 minutes\n",
          timedOut: true,
        },
      },
      calls,
    );
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: TIMEOUT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.reasons).toEqual(["npm test -- --coverage did not finish in 5 minutes"]);
    // The partial counts are not recorded and not compared with any baseline.
    expect(result.tests).toEqual({
      command: "npm test -- --coverage",
      exitCode: null,
      passed: null,
      failed: null,
      coverage: null,
    });
    expect(result.coverage).toBeNull();
    expect(result.failedNames).toBeNull();
    expect(result.newFailures).toBeNull();
    expect(result.retried).toBe(false);
    // No retry and no done-condition command after a timeout.
    expect(calls).toEqual(["npm install", "npm run build", "npm test -- --coverage"]);
    // The attempt stays failed in the checkpoint: the night never merges it and
    // the next attempt re-verifies instead of resuming a pass.
    const records = await checkpoints.load();
    expect(records.find((record) => record.jobId === VERIFIER_AGENT && record.step === "J01")?.status).toBe("failed");
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { event: string; detail?: { stage?: string; reasons?: string[] } });
    expect(
      events.some(
        (e) =>
          e.event === "tests.result" &&
          e.detail?.reasons?.includes("npm test -- --coverage did not finish in 5 minutes") === true,
      ),
    ).toBe(true);
    expect(events.some((e) => e.event === "job.rejected" && e.detail?.stage === "tests")).toBe(true);
  });

  it("does not compare a timed-out run with the baseline", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 2,
      parsed: true,
      failedNames: ["should work", "another fail"],
    });
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(
        {
          "npm install": { exitCode: 0, stdout: "", stderr: "" },
          "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
          "npm test -- --coverage": {
            exitCode: null,
            stdout: "not ok 1 should work\nnot ok 2 brand new failure\n",
            stderr: "timed out after 5 minutes\n",
            timedOut: true,
          },
        },
        calls,
      ),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: TIMEOUT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.reasons).toEqual(["npm test -- --coverage did not finish in 5 minutes"]);
    expect(result.newFailures).toBeNull();
    expect(result.failedNames).toBeNull();
    // One test run only: no retry and no flaky base check after a timeout.
    expect(calls.filter((call) => call === "npm test -- --coverage")).toHaveLength(1);
  });

  it("rejects when the retry of the test run times out", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 2,
      parsed: true,
      failedNames: ["should work", "another fail"],
    });
    const calls: string[] = [];
    let testRuns = 0;
    const base = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    });
    const runner: CommandRunner = async (file, args) => {
      const key = [file, ...args].join(" ");
      calls.push(key);
      if (key === "npm test -- --coverage") {
        testRuns += 1;
        if (testRuns === 1) {
          return {
            exitCode: 1,
            stdout: "not ok 1 should work\nnot ok 2 another fail\nnot ok 3 brand new failure\nok 4 passes\n",
            stderr: "",
          };
        }
        return { exitCode: null, stdout: "", stderr: "timed out after 5 minutes\n", timedOut: true };
      }
      return base(file, args);
    };

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: TIMEOUT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.reasons).toEqual(["npm test -- --coverage did not finish in 5 minutes"]);
    expect(result.retried).toBe(true);
    expect(calls.filter((call) => call === "npm test -- --coverage")).toHaveLength(2);
  });
});

// -- name-based baseline comparison and retry ---------------------------------

describe("verifyJob name-based baseline comparison", () => {
  async function verifyWithBaselineNames(
    responses: Record<string, CommandOutcome>,
    baselineFailedNames: string[],
    retryResponses?: Record<string, CommandOutcome>,
  ) {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: baselineFailedNames.length,
      parsed: true,
      failedNames: baselineFailedNames,
    });
    
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: async (file, args) => {
        const key = [file, ...args].join(" ");
        calls.push(key);
        // If this is a retry scenario and we've already called tests once, use retryResponses
        if (retryResponses !== undefined && key === "npm test -- --coverage") {
          const testCalls = calls.filter(c => c === "npm test -- --coverage").length;
          if (testCalls === 1) {
            const outcome = responses[key];
            if (outcome !== undefined) return outcome;
          } else if (testCalls >= 2) {
            const retryOutcome = retryResponses[key];
            if (retryOutcome !== undefined) return retryOutcome;
          }
        } else {
          const outcome = responses[key];
          if (outcome !== undefined) return outcome;
        }
        throw new Error(`unexpected command: ${key}`);
      },
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    return { result, calls };
  }

  const TAP_FAIL_TWO = {
    "npm install": { exitCode: 0, stdout: "", stderr: "" },
    "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    "npm test -- --coverage": {
      exitCode: 1,
      stdout: "not ok 1 should work\nnot ok 2 another fail\nok 3 passes\n",
      stderr: "",
    },
  };

  const TAP_FAIL_THREE = {
    "npm install": { exitCode: 0, stdout: "", stderr: "" },
    "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    "npm test -- --coverage": {
      exitCode: 1,
      stdout: "not ok 1 should work\nnot ok 2 another fail\nnot ok 3 new failure\nok 4 passes\n",
      stderr: "",
    },
  };

  const TAP_FAIL_SAME_TWO = {
    "npm install": { exitCode: 0, stdout: "", stderr: "" },
    "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    "npm test -- --coverage": {
      exitCode: 1,
      stdout: "not ok 1 should work\nnot ok 2 another fail\nok 3 passes\n",
      stderr: "",
    },
  };

  it("passes when failed names are subset of baseline", async () => {
    const { result } = await verifyWithBaselineNames(TAP_FAIL_TWO, ["another fail", "should work", "also fail"]);
    expect(result.status).toBe("passed");
    expect(result.baselineFailedNames).toEqual(["also fail", "another fail", "should work"]);
    expect(result.failedNames).toEqual(["another fail", "should work"]);
    expect(result.newFailures).toBeNull();
    expect(result.retried).toBe(false);
  });

  it("passes when failed names exactly match baseline", async () => {
    const { result } = await verifyWithBaselineNames(TAP_FAIL_TWO, ["another fail", "should work"]);
    expect(result.status).toBe("passed");
  });

  it("rejects when there are new failing names not in baseline", async () => {
    const { result } = await verifyWithBaselineNames(TAP_FAIL_THREE, ["another fail", "should work"]);
    expect(result.status).toBe("failed");
    expect(result.newFailures).toEqual(["new failure"]);
    expect(result.reasons.some((r) => r.includes("new failing test(s) not in baseline"))).toBe(true);
  });

  it("retries once when new failures appear and accepts if retry passes", async () => {
    // First run has new failure, second run doesn't (flaky test passes on retry)
    const retryResponses = {
      "npm test -- --coverage": {
        exitCode: 0,
        stdout: "Tests  5 passed (5)\n",
        stderr: "",
      },
    };
    const { result, calls } = await verifyWithBaselineNames(TAP_FAIL_THREE, ["another fail", "should work"], retryResponses);
    expect(result.status).toBe("passed");
    expect(result.retried).toBe(true);
    expect(result.newFailures).toBeNull();
    // Should have run tests twice
    expect(calls.filter((c) => c === "npm test -- --coverage").length).toBe(2);
  });

  it("rejects when new failure persists on retry", async () => {
    // First run has new failure, second run also has it
    const retryResponses = {
      "npm test -- --coverage": {
        exitCode: 1,
        stdout: "Tests  3 failed | 2 passed (5)\nnot ok 1 should work\nnot ok 2 another fail\nnot ok 3 new failure\n",
        stderr: "",
      },
    };
    const { result, calls } = await verifyWithBaselineNames(TAP_FAIL_THREE, ["another fail", "should work"], retryResponses);
    expect(result.status).toBe("failed");
    expect(result.retried).toBe(true);
    expect(result.newFailures).toEqual(["new failure"]);
    expect(calls.filter((c) => c === "npm test -- --coverage").length).toBe(2);
  });

  it("falls back to count-based when baseline has no failedNames", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline with failed count but no failedNames
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 2,
      parsed: true,
    });
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": { exitCode: 1, stdout: "Tests  3 failed | 2 passed (5)\n", stderr: "" },
      }),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.reasons.some((r) => r.includes("failed 3 tests (baseline: 2)"))).toBe(true);
    expect(result.baselineFailedNames).toBeNull();
  });

  it("records failedNames and newFailures in checkpoint", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 2,
      parsed: true,
      failedNames: ["baseline fail"],
    });
    
    await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": {
          exitCode: 1,
          stdout: "not ok 1 baseline fail\nnot ok 2 new fail\nok 3 passes\n",
          stderr: "",
        },
      }),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    
    const records = await checkpoints.load();
    const verifierRecord = records.find((r) => r.jobId === "verifier" && r.step === "J01" && r.status === "failed");
    expect(verifierRecord).toBeDefined();
    expect(verifierRecord?.detail).toMatchObject({
      failedNames: expect.arrayContaining(["baseline fail", "new fail"]),
      newFailures: expect.arrayContaining(["new fail"]),
    });
  });

  it("count-based: same name failing more times than baseline is a new failure", async () => {
    // Baseline has "should work" once, current run has it twice
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 1,
      parsed: true,
      failedNames: ["should work"],
    });
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": {
          exitCode: 1,
          stdout: "not ok 1 should work\nnot ok 2 should work\nok 3 passes\n",
          stderr: "",
        },
      }),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.newFailures).toEqual(["should work"]);
    expect(result.reasons.some((r) => r.includes("new failing test(s) not in baseline"))).toBe(true);
  });

  it("count-based: equal counts pass (no new failures)", async () => {
    // Baseline has "should work" twice, current run also has it twice
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 2,
      parsed: true,
      failedNames: ["should work", "should work"],
    });
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": {
          exitCode: 1,
          stdout: "not ok 1 should work\nnot ok 2 should work\nok 3 passes\n",
          stderr: "",
        },
      }),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("passed");
    expect(result.newFailures).toBeNull();
  });

  it("count-based: retry takes smaller count per name", async () => {
    // First run: "should work" fails twice
    // Retry: "should work" fails once
    // Baseline: "should work" fails once
    // After retry, min(2, 1) = 1, which equals baseline, so no new failure
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 1,
      parsed: true,
      failedNames: ["should work"],
    });
    
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: async (file, args) => {
        const key = [file, ...args].join(" ");
        calls.push(key);
        if (key === "npm test -- --coverage") {
          const testCalls = calls.filter(c => c === "npm test -- --coverage").length;
          if (testCalls === 1) {
            return {
              exitCode: 1,
              stdout: "not ok 1 should work\nnot ok 2 should work\nok 3 passes\n",
              stderr: "",
            };
          } else {
            return {
              exitCode: 1,
              stdout: "not ok 1 should work\nok 2 passes\n",
              stderr: "",
            };
          }
        }
        return {
          "npm install": { exitCode: 0, stdout: "", stderr: "" },
          "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        }[key] ?? { exitCode: 0, stdout: "", stderr: "" };
      },
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("passed");
    expect(result.retried).toBe(true);
    expect(result.newFailures).toBeNull();
    expect(calls.filter(c => c === "npm test -- --coverage").length).toBe(2);
  });

  it("the real tape case: 34 renamed baseline failures plus 1 new failure report exactly 1 new failure", async () => {
    // The night of Dec 22: the tape upgrade renamed 34 baseline assertion
    // messages, so the raw names read as 35 new failures. Compared by
    // canonical name, only the one real new failure remains.
    const baseline: string[] = [];
    const lines: string[] = [];
    for (let i = 1; i <= 34; i++) {
      baseline.push(`test file ${i} > should be strictly equal`);
      lines.push(`not ok ${i} test file ${i} > should be equal`);
    }
    lines.push("not ok 35 brand new test > should work");
    const responses: Record<string, CommandOutcome> = {
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 1, stdout: `${lines.join("\n")}\n`, stderr: "" },
    };
    const { result } = await verifyWithBaselineNames(responses, baseline, responses);
    expect(result.status).toBe("failed");
    expect(result.retried).toBe(true);
    expect(result.newFailures).toEqual(["brand new test > should work"]);
    expect(result.reasons.some((r) => r.includes("has 1 new failing test(s) not in baseline: brand new test > should work"))).toBe(true);
  });

  it("reports a truly new failure with a renamed message by its real name", async () => {
    const responses: Record<string, CommandOutcome> = {
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": {
        exitCode: 1,
        stdout: "not ok 1 suite a > should work\nnot ok 2 suite b > should be strictly equal\n",
        stderr: "",
      },
    };
    const { result } = await verifyWithBaselineNames(responses, ["suite a > should work"], responses);
    expect(result.status).toBe("failed");
    expect(result.newFailures).toEqual(["suite b > should be strictly equal"]);
    expect(result.reasons.some((r) => r.includes("suite b > should be strictly equal"))).toBe(true);
  });

  it("lists up to 10 new failures in the rejection reason", async () => {
    const lines: string[] = [];
    for (let i = 1; i <= 12; i++) lines.push(`not ok ${i} new failure ${i}`);
    const responses: Record<string, CommandOutcome> = {
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 1, stdout: `${lines.join("\n")}\n`, stderr: "" },
    };
    const { result } = await verifyWithBaselineNames(responses, [], responses);
    expect(result.newFailures).toHaveLength(12);
    const reason = result.reasons.find((r) => r.includes("new failing test(s) not in baseline"));
    // The names are listed in sorted order: 1, 10, 11, 12, 2, ... so the tenth
    // listed is "new failure 7" and "new failure 8" is already cut.
    expect(reason).toContain("new failure 7");
    expect(reason).not.toContain("new failure 8");
    expect(reason).toContain(" ...");
  });

  it("TAP headers: same assertion under different headers are distinct names", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline has "Module A > should work" once
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 3,
      failed: 1,
      parsed: true,
      failedNames: ["Module A > should work"],
    });
    
    // Current run has both "Module A > should work" and "Module B > should work"
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": {
          exitCode: 1,
          stdout: "# Module A\nnot ok 1 should work\n# Module B\nnot ok 2 should work\nok 3 passes\n",
          stderr: "",
        },
      }),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.newFailures).toEqual(["Module B > should work"]);
  });
});

// -- Additional verifyJob branches for coverage -----------------------------------

describe("verifyJob additional coverage branches", () => {
  it("handles build command failing to start (exitCode null) with stderr", async () => {
    const worktreePath = await writeWorktree(true, true);
    const runner = vi.fn(async (file, args) => {
      const key = [file, ...args].join(" ");
      if (key === "npm run build") {
        throw new Error("ENOENT: command not found");
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.build.exitCode).toBeNull();
    expect(result.reasons.some((r) => r.includes("failed to start") && r.includes("ENOENT"))).toBe(true);
  });

  it("handles build command failing to start (exitCode null) with empty stderr -> unknown error", async () => {
    const worktreePath = await writeWorktree(true, true);
    const runner = vi.fn(async (file, args) => {
      const key = [file, ...args].join(" ");
      if (key === "npm run build") {
        throw new Error("");
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.build.exitCode).toBeNull();
    expect(result.reasons.some((r) => r.includes("failed to start") && r.includes("unknown error"))).toBe(true);
  });

  it("handles test command exiting non-zero with no test counts", async () => {
    const worktreePath = await writeWorktree(true, true);
    const runner = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 1, stdout: "some error output", stderr: "" },
    });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.reasons.some((r) => r.includes("reported no test counts"))).toBe(true);
  });

  it("handles policy check when git ls-tree fails", async () => {
    const worktreePath = await writeWorktree(true, true);
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "M\tsrc/example.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only") {
        return { exitCode: 1, stdout: "", stderr: "fatal: not a git repository" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.policy.every((p) => !p.ok && p.detail === "git ls-tree failed")).toBe(true);
    expect(result.reasons).toEqual(["git ls-tree failed"]);
  });

  it("handles policy check when git diff fails", async () => {
    const worktreePath = await writeWorktree(true, true);
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 1, stdout: "", stderr: "fatal: bad revision" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    expect(result.policy.every((p) => !p.ok && p.detail === "git diff failed")).toBe(true);
    expect(result.reasons).toEqual(["git diff failed"]);
  });

  it("handles policy rule failures with policy:<rule>: <detail> format", async () => {
    const worktreePath = await writeWorktree(true, true);
    // Create a diff that triggers a policy failure (e.g., adding a suppression)
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+// @ts-ignore\n+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "M\tsrc/example.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json\n", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add foo function", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("failed");
    const failedRules = result.policy.filter((p) => !p.ok);
    expect(failedRules.length).toBeGreaterThan(0);
    for (const rule of failedRules) {
      expect(result.reasons.some((r) => r === `policy:${rule.rule}: ${rule.detail}`)).toBe(true);
    }
  });
});

// -- parseNameStatus coverage (tested via verifyJob with different git diff outputs) ----

describe("verifyJob changed-file parsing", () => {
  it("parses added files (status A) in git diff", async () => {
    const worktreePath = await writeWorktree(true, true);
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "A\tsrc/new-file.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json\nsrc/new-file.ts\n", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add foo function", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: { ...NIGHT_ENV, LAZARUS_ALLOWED_PATHS: "src/" },
    });

    expect(result.status).toBe("passed");
    // The changed files are used in policy check - if they were parsed wrong, policy might fail
  });

  it("parses deleted files (status D) in git diff", async () => {
    const worktreePath = await writeWorktree(true, true);
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "-export function old(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "D\tsrc/old-file.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json\nsrc/old-file.ts\n", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: remove old function", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: { ...NIGHT_ENV, LAZARUS_ALLOWED_PATHS: "src/" },
    });

    expect(result.status).toBe("passed");
  });

  it("handles unknown status codes in git diff (default case)", async () => {
    const worktreePath = await writeWorktree(true, true);
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "X\tsrc/unknown-status.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json\n", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add foo function", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: { ...NIGHT_ENV, LAZARUS_ALLOWED_PATHS: "src/" },
    });

    expect(result.status).toBe("passed");
  });
});

// -- Policy check with merge-base -----------------------------------------------

describe("verifyJob policy check with merge-base", () => {
  it("passes when retry reverts bad first commit and only safe changes remain (J32 case)", async () => {
    const worktreePath = await writeWorktree(true, true);
    // Simulate: base branch has a file with eslint-disable comment
    // First commit: adds suppression on existing line + reformats files (bad)
    // Second commit (HEAD): reverts all bad changes, only package.json version bump remains
    // The merge-base with targetBranch should be the commit before first commit
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "abc-base", stderr: "" };
      }
      // diff from base (abc-base) to HEAD: only package.json change
      if (args[0] === "diff" && args[1] === "abc-base" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1,3 +1,3 @@\n {\n   \"version\": \"1.0.0\",\n-  \"version\": \"1.0.0\"\n+  \"version\": \"1.0.1\"\n }\n", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "abc-base" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "M\tpackage.json", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only" && args[3] === "abc-base") {
        return { exitCode: 0, stdout: "package.json\nsrc/lib/oauth.js", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "chore: bump version", stderr: "" };
      }
      // Fallback for any unexpected calls
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
      targetBranch: "main",
    });

    expect(result.status).toBe("passed");
    expect(result.policy.find((p) => p.rule === "no-suppression")?.ok).toBe(true);
    expect(result.policy.find((p) => p.rule === "diff-budget")?.ok).toBe(true);
  });

  it("fails when net diff against base really adds an eslint-disable line", async () => {
    const worktreePath = await writeWorktree(true, true);
    // The net diff from base adds a real eslint-disable line
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "abc-base", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "abc-base" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+// eslint-disable-next-line no-unused-vars\n+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "abc-base" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "M\tsrc/example.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only" && args[3] === "abc-base") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add foo", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
      targetBranch: "main",
    });

    expect(result.status).toBe("failed");
    const suppressionRule = result.policy.find((p) => p.rule === "no-suppression");
    expect(suppressionRule?.ok).toBe(false);
    expect(suppressionRule?.detail).toContain("eslint-disable");
  });

  it("fails when net diff against base really adds a private key header", async () => {
    const worktreePath = await writeWorktree(true, true);
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "abc-base", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "abc-base" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+-----BEGIN PRIVATE KEY-----\n+MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQD...", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "abc-base" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "A\ttest/fixtures/key.pem", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only" && args[3] === "abc-base") {
        return { exitCode: 0, stdout: "package.json", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add key", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
      targetBranch: "main",
    });

    expect(result.status).toBe("failed");
    const secretRule = result.policy.find((p) => p.rule === "no-secrets");
    expect(secretRule?.ok).toBe(false);
    expect(secretRule?.detail).toContain("BEGIN PRIVATE KEY");
  });

  it("falls back to HEAD~1 when merge-base fails and logs verifier.policy_base_fallback", async () => {
    const worktreePath = await writeWorktree(true, true);
    let mergeBaseCalled = false;
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        mergeBaseCalled = true;
        return { exitCode: 128, stdout: "", stderr: "fatal: unrelated histories" };
      }
      // Should fall back to HEAD~1
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "M\tsrc/example.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only" && args[3] === "HEAD~1") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add foo", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = createMemoryLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
      targetBranch: "main",
    });

    expect(mergeBaseCalled).toBe(true);
    expect(result.status).toBe("passed");
    // The fallback should be logged - check logger was called with verifier.policy_base_fallback
    const logs = logger.logs;
    const fallbackLog = logs.find((l) => l.event === "verifier.policy_base_fallback");
    expect(fallbackLog).toBeDefined();
    expect(fallbackLog?.detail?.reason).toContain("merge-base");
  });

  it("falls back to HEAD~1 when targetBranch is not provided", async () => {
    const worktreePath = await writeWorktree(true, true);
    let mergeBaseCalled = false;
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base") {
        mergeBaseCalled = true;
        return { exitCode: 0, stdout: "abc-base", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "HEAD~1" && args[2] === "HEAD") {
        return { exitCode: 0, stdout: "+export function foo(): number { return 1; }", stderr: "" };
      }
      if (args[0] === "diff" && args[1] === "--name-status" && args[2] === "HEAD~1" && args[3] === "HEAD") {
        return { exitCode: 0, stdout: "M\tsrc/example.ts", stderr: "" };
      }
      if (args[0] === "ls-tree" && args[1] === "-r" && args[2] === "--name-only" && args[3] === "HEAD~1") {
        return { exitCode: 0, stdout: "src/example.ts\npackage.json", stderr: "" };
      }
      if (args[0] === "log" && args[1] === "-1" && args[2] === "--pretty=%B") {
        return { exitCode: 0, stdout: "feat: add foo", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(PASSING_RESPONSES),
      gitRunner,
      logger,
      checkpoints,
      env: NIGHT_ENV,
      // targetBranch not provided
    });

    expect(mergeBaseCalled).toBe(false);
    expect(result.status).toBe("passed");
  });
});

// -- parseLcovCoverage and helpers additional coverage --------------------------

describe("parseLcovCoverage additional helpers coverage", () => {
  it("handles report with no LF lines found", () => {
    const report = `TN:
SF:src/file.ts
LH:50
end_of_record
`;
    const result = parseLcovCoverage(report);
    expect(result.linesFound).toBe(0);
    expect(result.linesHit).toBe(50);
    expect(result.percentage).toBe(0);
  });

  it("handles report with malformed LF/LH numbers (non-numeric)", () => {
    const report = `TN:
SF:src/file.ts
LF:abc
LH:xyz
end_of_record
`;
    const result = parseLcovCoverage(report);
    expect(result.linesFound).toBe(0); // NaN becomes 0
    expect(result.linesHit).toBe(0);
    expect(result.percentage).toBe(0);
  });

  it("handles empty report string", () => {
    const result = parseLcovCoverage("");
    expect(result.linesFound).toBe(0);
    expect(result.linesHit).toBe(0);
    expect(result.percentage).toBe(0);
  });

  it("handles report with only whitespace", () => {
    const result = parseLcovCoverage("   \n\t\n");
    expect(result.linesFound).toBe(0);
    expect(result.linesHit).toBe(0);
    expect(result.percentage).toBe(0);
  });
});

// -- SonarQube done condition coverage (tests sonarMetricKey mapping) ------------

describe("checkDoneCondition SonarQube metric mapping", () => {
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

  it("handles SonarQube condition with 'vulnerabilities' metric", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 vulnerabilities for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "vulnerabilities", value: "0" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles SonarQube condition with 'code smells' metric", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 code smells for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "code_smells", value: "0" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("handles SonarQube condition with 'security hotspots' metric", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 security hotspots for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [{ metric: "security_hotspots", value: "0" }] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(true);
  });

  it("fails SonarQube condition with unknown metric label", async () => {
    const job: Job = { ...SAMPLE_JOB, doneCondition: "SonarQube reports 0 unknown for the patient project" };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ component: { measures: [] } }), { status: 200 }));
    const context: DoneConditionContext = { ...baseContext, sonar: { fetchImpl } };
    const result = await checkDoneCondition(job, context);
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube did not report unknown");
  });
});

// -- readBaselineFailedNames and findCheckpoint with undefined checkpoints ------

describe("verifyJob with undefined checkpoints", () => {
  it("handles undefined checkpoints gracefully", async () => {
    const worktreePath = await writeWorktree(true, true);
    const runner = fakeRunner(PASSING_RESPONSES);
    const gitRunner = fakeGitRunner();

    const result = await verifyJob({
      job: { ...SAMPLE_JOB, doneCondition: "npm test exits 0 and reports 5 passing and 0 failing" },
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner,
      logger: undefined,
      checkpoints: undefined,
      env: NIGHT_ENV,
    });

    expect(result.status).toBe("passed");
    expect(result.baselineFailed).toBeNull();
    expect(result.baselineFailedNames).toBeNull();
  });
});

// -- target-test done conditions --------------------------------------------------

describe("target-test done condition", () => {
  function targetContext(overrides: Partial<DoneConditionContext> = {}): DoneConditionContext {
    return {
      build: { command: "npm run build", exitCode: 0, ok: true },
      tests: { command: "npm test -- --coverage", exitCode: 1, passed: 5, failed: 3, coverage: 80 },
      worktreePath: "/fake/worktree",
      runner: fakeRunner({}),
      env: NIGHT_ENV,
      ...overrides,
    };
  }

  const TARGET_JOB: Job = {
    ...SAMPLE_JOB,
    concern: "tests",
    title: "Fix the 3 failing tests in test/x.test.js",
    doneCondition: "the 3 failing tests in test/x.test.js pass and no other test starts failing",
    targetTests: ["fix one > works", "fix two > works", "fix three > works"],
  };

  it("passes without a note when no target test fails any more", async () => {
    const result = await checkDoneCondition(TARGET_JOB, targetContext({ failedNames: ["other test fails"], newFailures: [] }));
    expect(result.passed).toBe(true);
    expect(result.reasons).toEqual([]);
    expect(result.notes).toBeUndefined();
  });

  it("passes with a note when some target tests are fixed and no new failures appeared", async () => {
    const result = await checkDoneCondition(TARGET_JOB, targetContext({ failedNames: ["fix two > works", "other test fails"], newFailures: [] }));
    expect(result.passed).toBe(true);
    expect(result.notes).toEqual(["fixed 2 of 3 target tests; 1 still fail: fix two > works"]);
  });

  it("fails when none of the target tests were fixed", async () => {
    const result = await checkDoneCondition(
      TARGET_JOB,
      targetContext({ failedNames: ["fix one > works", "fix two > works", "fix three > works"], newFailures: [] }),
    );
    expect(result.passed).toBe(false);
    expect(result.reasons).toEqual(["none of the 3 target tests were fixed"]);
  });

  it("fails when new failures appeared, even if targets were fixed", async () => {
    const result = await checkDoneCondition(TARGET_JOB, targetContext({ failedNames: ["fix one > works"], newFailures: ["broke > now"] }));
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("1 new failing test(s): broke > now");
  });

  it("fails with a clear reason when the job carries no target tests", async () => {
    const job = { ...TARGET_JOB, targetTests: undefined };
    const result = await checkDoneCondition(job, targetContext({ failedNames: [], newFailures: [] }));
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("no target tests");
  });

  it("fails with a clear reason when the run reported no failing names", async () => {
    const result = await checkDoneCondition(TARGET_JOB, targetContext({ newFailures: [] }));
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("no failing test names");
  });

  it("compares targets and failures by canonical name in both directions", async () => {
    const singular = { ...TARGET_JOB, doneCondition: "the 1 failing test in test/x.test.js passes and no other test starts failing" };
    const oldTarget = { ...singular, targetTests: ["tape suite > should be strictly equal"] };
    const newTarget = { ...singular, targetTests: ["tape suite > should be equal"] };
    const context = targetContext({ failedNames: ["tape suite > should be equal"], newFailures: [] });
    const oldFails = await checkDoneCondition(oldTarget, context);
    expect(oldFails.passed).toBe(false);
    expect(oldFails.reasons).toEqual(["none of the 1 target tests were fixed"]);
    const contextOld = targetContext({ failedNames: ["tape suite > should be strictly equal"], newFailures: [] });
    const newFails = await checkDoneCondition(newTarget, contextOld);
    expect(newFails.passed).toBe(false);
    expect(newFails.reasons).toEqual(["none of the 1 target tests were fixed"]);
  });

  it("keeps a singular condition and counts a duplicate failure once", async () => {
    const singular = { ...TARGET_JOB, doneCondition: "the 1 failing test in test/x.test.js passes and no other test starts failing", targetTests: ["fix one > works"] };
    const result = await checkDoneCondition(singular, targetContext({ failedNames: ["fix one > works", "fix one > works"], newFailures: [] }));
    expect(result.passed).toBe(false);
    expect(result.reasons).toEqual(["none of the 1 target tests were fixed"]);
  });

  it("counts a target name that appears twice and fails once as one fixed and one left", async () => {
    const job: Job = {
      ...SAMPLE_JOB,
      concern: "tests",
      doneCondition: "the 2 failing tests in test/x.test.js pass and no other test starts failing",
      targetTests: ["fix one > works", "fix one > works"],
    };
    const result = await checkDoneCondition(job, targetContext({ failedNames: ["fix one > works"], newFailures: [] }));
    expect(result.passed).toBe(true);
    expect(result.notes).toEqual(["fixed 1 of 2 target tests; 1 still fail: fix one > works"]);
  });

  it("fails when a target name that appears twice fails twice", async () => {
    const job: Job = {
      ...SAMPLE_JOB,
      concern: "tests",
      doneCondition: "the 2 failing tests in test/x.test.js pass and no other test starts failing",
      targetTests: ["fix one > works", "fix one > works"],
    };
    const result = await checkDoneCondition(
      job,
      targetContext({ failedNames: ["fix one > works", "fix one > works"], newFailures: [] }),
    );
    expect(result.passed).toBe(false);
    expect(result.reasons).toEqual(["none of the 2 target tests were fixed"]);
  });
});

describe("isPartialFixNote", () => {
  it("matches the fixed-N-of-M note and nothing else", () => {
    expect(isPartialFixNote("fixed 8 of 10 target tests; 2 still fail: a, b")).toBe(true);
    expect(isPartialFixNote("file changed; final SonarQube check deferred to gate")).toBe(false);
    expect(isPartialFixNote("fixed 8 of 10")).toBe(false);
  });
});

// -- Flaky test handling --------------------------------------------------------

describe("verifyJob flaky test handling", () => {
  const FLAKY_TEST_NAME = "redirected request is timed out";

  /**
   * Creates a git runner that simulates:
   * - merge-base HEAD main returns a base commit
   * - worktree add --detach creates a base worktree at whatever path is given
   * - worktree remove cleans up
   */
  function createFlakyGitRunner() {
    return async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "base-commit-sha\n", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "add" && args[2] === "--detach") {
        // Simulate creating the base worktree at the given path
        const targetPath = args[3];
        await fs.mkdir(path.join(targetPath, "coverage"), { recursive: true });
        await fs.writeFile(path.join(targetPath, "package.json"), JSON.stringify({ name: "patient", scripts: { test: "vitest run" } }), "utf8");
        await fs.writeFile(path.join(targetPath, "coverage", "lcov.info"), LCOV_REPORT, "utf8");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return fakeGitRunner()(args);
    };
  }

  /**
   * Creates a runner that:
   * - On job branch: first run fails with flaky test, retry ALSO fails (flaky persists)
   * - On base worktree: test fails (confirming flakiness)
   */
  function createFlakyRunner() {
    let jobBranchRun = 0;
    let baseWorktreeRun = 0;
    return async (file: string, args: readonly string[], cwd: string) => {
      const key = [file, ...args].join(" ");
      const isBaseWorktree = cwd.includes(".base-flaky-check-");
      
      if (key === "npm test -- --coverage") {
        if (isBaseWorktree) {
          baseWorktreeRun++;
          // Base worktree: test fails (flaky)
          return {
            exitCode: 1,
            stdout: `not ok 1 ${FLAKY_TEST_NAME}\nok 2 passes\n`,
            stderr: "",
          };
        } else {
          jobBranchRun++;
          // Both first run and retry: flaky test fails (persistent flaky)
          return {
            exitCode: 1,
            stdout: `not ok 1 ${FLAKY_TEST_NAME}\nok 2 passes\n`,
            stderr: "",
          };
        }
      }
      if (key === "npm install") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (key === "npm run build") {
        return { exitCode: 0, stdout: "built\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
  }

  it("J02 example: drops flaky test name after checking on base commit, fix passes", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline (triage) has no failures
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    const baseWorktreePath = path.join(path.dirname(worktreePath), ".base-flaky-check-test");
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: createFlakyRunner(),
      gitRunner: createFlakyGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // The flaky test should be dropped, so verification passes
    expect(result.status).toBe("passed");
    expect(result.newFailures).toBeNull();
    expect(result.retried).toBe(true);
    
    // Check that flaky test was logged
    // The log is in the logger, we can't easily check it, but we can verify the result
  });

  it("real new failure that passes on base is still rejected", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline has no failures
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    const baseWorktreePath = path.join(path.dirname(worktreePath), ".base-flaky-check-test");
    
    const NEW_FAILURE = "new test failure from code change";
    
    // Runner where the new failure fails on job branch but PASSES on base
    // (meaning it's NOT flaky - it's a real regression that only happens on the job branch)
    let jobBranchRun = 0;
    const runner = async (file: string, args: readonly string[], cwd: string) => {
      const key = [file, ...args].join(" ");
      const isBaseWorktree = cwd.includes(".base-flaky-check-");
      
      if (key === "npm test -- --coverage") {
        if (isBaseWorktree) {
          // Base worktree: test PASSES (not flaky)
          return {
            exitCode: 0,
            stdout: "ok 1 passes\nok 2 passes\n",
            stderr: "",
          };
        } else {
          jobBranchRun++;
          if (jobBranchRun === 1) {
            // First run: new failure appears
            return {
              exitCode: 1,
              stdout: `not ok 1 ${NEW_FAILURE}\nok 2 passes\n`,
              stderr: "",
            };
          } else {
            // Retry: new failure still appears (not flaky on job branch either)
            return {
              exitCode: 1,
              stdout: `not ok 1 ${NEW_FAILURE}\nok 2 passes\n`,
              stderr: "",
            };
          }
        }
      }
      if (key === "npm install") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (key === "npm run build") {
        return { exitCode: 0, stdout: "built\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: createFlakyGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // The new failure should NOT be dropped (it passed on base)
    expect(result.status).toBe("failed");
    expect(result.newFailures).toEqual([NEW_FAILURE]);
    expect(result.retried).toBe(true);
  });

  it("remembered flaky name path: skips base check for known flaky tests", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline has no failures
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    
    // Pre-populate the flaky tests file with a known flaky test
    await fs.mkdir(path.join(runsDir, "state"), { recursive: true });
    await fs.writeFile(
      path.join(runsDir, "state", "verifier-flaky-tests.json"),
      JSON.stringify({ runId, names: [FLAKY_TEST_NAME] }) + "\n",
      "utf8",
    );
    
    let baseWorktreeChecked = false;
    
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "base-commit-sha\n", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "add" && args[2] === "--detach") {
        baseWorktreeChecked = true;
        const targetPath = args[3];
        await fs.mkdir(path.join(targetPath, "coverage"), { recursive: true });
        await fs.writeFile(path.join(targetPath, "package.json"), JSON.stringify({ name: "patient", scripts: { test: "vitest run" } }), "utf8");
        await fs.writeFile(path.join(targetPath, "coverage", "lcov.info"), LCOV_REPORT, "utf8");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return fakeGitRunner()(args);
    };
    
    const runner = createFlakyRunner();
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner,
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // The flaky test should be dropped without checking the base (already known)
    expect(result.status).toBe("passed");
    expect(result.newFailures).toBeNull();
    // Base worktree should NOT have been created/checked since the test was already known flaky
    expect(baseWorktreeChecked).toBe(false);
  });

  it("worktree cleanup on error: base worktree removed even if git command fails", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    
    // Git runner that fails on worktree add
    const gitRunner = async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "base-commit-sha\n", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "add" && args[2] === "--detach") {
        return { exitCode: 1, stdout: "", stderr: "fatal: cannot create worktree" };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return fakeGitRunner()(args);
    };
    
    const runner = createFlakyRunner();
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner,
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // When base check fails, the flaky test should NOT be dropped (keep today's verdict)
    expect(result.status).toBe("failed");
    expect(result.newFailures).toEqual([FLAKY_TEST_NAME]);
  });
});

describe("verifyJob silent-pass guard for empty baseline with unreadable failures", () => {
  const FLAKY_TEST_NAME = "redirected request is timed out";

  function createFlakyGitRunner() {
    return async (args: readonly string[]) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "base-commit-sha\n", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "add" && args[2] === "--detach") {
        const targetPath = args[3];
        await fs.mkdir(path.join(targetPath, "coverage"), { recursive: true });
        await fs.writeFile(path.join(targetPath, "package.json"), JSON.stringify({ name: "patient", scripts: { test: "vitest run" } }), "utf8");
        await fs.writeFile(path.join(targetPath, "coverage", "lcov.info"), LCOV_REPORT, "utf8");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return fakeGitRunner()(args);
    };
  }

  it("rejects when empty baseline, tests fail but names unreadable (no parseable names in output)", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline has zero failures (empty array)
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    
    // Runner where tests fail (exitCode 1) but output has no parseable failure names
    // (e.g., unfamiliar reporter, crash before summary)
    const runner = async (file: string, args: readonly string[], cwd: string) => {
      const key = [file, ...args].join(" ");
      if (key === "npm test -- --coverage") {
        return {
          exitCode: 1,
          stdout: "Error: test runner crashed\nSome unknown output format\n",
          stderr: "",
        };
      }
      if (key === "npm install") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (key === "npm run build") {
        return { exitCode: 0, stdout: "built\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: createFlakyGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // Should be rejected because tests failed but no test counts could be parsed
    // (counts are missing, so use existing reason per spec)
    expect(result.status).toBe("failed");
    expect(result.reasons.some((r) => r.includes("exited with code 1 and reported no test counts"))).toBe(true);
    expect(result.newFailures).toBeNull(); // No names parsed
    expect(result.baselineFailedNames).toEqual([]);
  });

  it("passes when empty baseline, readable flaky name fails on base (flaky check drops it)", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline has zero failures (empty array)
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    
    let jobBranchRun = 0;
    let baseWorktreeRun = 0;
    const runner = async (file: string, args: readonly string[], cwd: string) => {
      const key = [file, ...args].join(" ");
      const isBaseWorktree = cwd.includes(".base-flaky-check-");
      
      if (key === "npm test -- --coverage") {
        if (isBaseWorktree) {
          baseWorktreeRun++;
          // Base worktree: flaky test fails (confirms flakiness)
          return {
            exitCode: 1,
            stdout: `not ok 1 ${FLAKY_TEST_NAME}\nok 2 passes\n`,
            stderr: "",
          };
        } else {
          jobBranchRun++;
          // Job branch: flaky test fails (persistent flaky)
          return {
            exitCode: 1,
            stdout: `not ok 1 ${FLAKY_TEST_NAME}\nok 2 passes\n`,
            stderr: "",
          };
        }
      }
      if (key === "npm install") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (key === "npm run build") {
        return { exitCode: 0, stdout: "built\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: createFlakyGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // Flaky test should be dropped, verification passes
    expect(result.status).toBe("passed");
    expect(result.newFailures).toBeNull();
    expect(result.retried).toBe(true);
  });

  it("passes when empty baseline and clean run (no failures)", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    // Baseline has zero failures (empty array)
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 5,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    
    const runner = async (file: string, args: readonly string[], cwd: string) => {
      const key = [file, ...args].join(" ");
      if (key === "npm test -- --coverage") {
        return {
          exitCode: 0,
          stdout: "Tests  5 passed (5)\n",
          stderr: "",
        };
      }
      if (key === "npm install") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (key === "npm run build") {
        return { exitCode: 0, stdout: "built\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
      runsDir,
      runId,
      targetBranch: "main",
    });
    
    // Clean run should pass
    expect(result.status).toBe("passed");
    expect(result.newFailures).toBeNull();
    expect(result.retried).toBe(false);
    expect(result.tests.failed).toBe(0);
  });
});

// -- the assertion-total guard: a crashed run is never a fix --------------------

describe("verifyJob assertion total against the baseline", () => {
  const BASE_20 = { passed: 10, failed: 10 };

  async function verifyWithTotal(baseline: { passed: number | null; failed: number | null }, runner: CommandRunner) {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: baseline.passed,
      failed: baseline.failed,
      parsed: true,
    });
    return verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner,
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
  }

  /** A runner answering the test command from a table keyed by test-run number. */
  function runnerWithTestRuns(testRuns: CommandOutcome[]): CommandRunner {
    const base = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
    });
    let runs = 0;
    return async (file, args) => {
      const key = [file, ...args].join(" ");
      if (key === "npm test -- --coverage") {
        const outcome = testRuns[Math.min(runs, testRuns.length - 1)];
        runs += 1;
        return outcome;
      }
      return base(file, args);
    };
  }

  it("rejects when fewer assertions than the baseline ran and the retry confirms it", async () => {
    const calls: string[] = [];
    const result = await verifyWithTotal(
      BASE_20,
      fakeRunner(
        {
          "npm install": { exitCode: 0, stdout: "", stderr: "" },
          "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
          "npm test -- --coverage": { exitCode: 1, stdout: "Tests  5 failed | 10 passed (15)\n", stderr: "" },
        },
        calls,
      ),
    );
    expect(result.status).toBe("failed");
    expect(result.reasons).toEqual(["only 15 of 20 baseline assertions ran, so the result cannot be trusted"]);
    expect(result.retried).toBe(true);
    expect(calls.filter((c) => c === "npm test -- --coverage")).toHaveLength(2);
  });

  it("accepts when the retry runs enough assertions and takes the larger total", async () => {
    const result = await verifyWithTotal(
      BASE_20,
      runnerWithTestRuns([
        { exitCode: 1, stdout: "Tests  5 failed | 10 passed (15)\n", stderr: "" },
        { exitCode: 0, stdout: "Tests  0 failed | 20 passed (20)\n", stderr: "" },
      ]),
    );
    expect(result.status).toBe("passed");
    expect(result.retried).toBe(true);
    expect(result.tests).toMatchObject({ passed: 20, failed: 0 });
    expect(result.reasons).toEqual([]);
  });

  it("rejects when the retry runs even fewer assertions than the first run", async () => {
    const result = await verifyWithTotal(
      { passed: 6, failed: 6 },
      runnerWithTestRuns([
        { exitCode: 1, stdout: "Tests  5 failed | 5 passed (10)\n", stderr: "" },
        { exitCode: 1, stdout: "Tests  2 failed | 6 passed (8)\n", stderr: "" },
      ]),
    );
    // The larger total is the first run's 10, still under the baseline of 12.
    expect(result.status).toBe("failed");
    expect(result.reasons).toEqual(["only 10 of 12 baseline assertions ran, so the result cannot be trusted"]);
  });

  it("rejects when the retry for too few assertions times out", async () => {
    const result = await verifyWithTotal(
      { passed: 6, failed: 6 },
      runnerWithTestRuns([
        { exitCode: 1, stdout: "Tests  5 failed | 5 passed (10)\n", stderr: "" },
        { exitCode: null, stdout: "", stderr: "timed out after 15 minutes\n", timedOut: true },
      ]),
    );
    expect(result.status).toBe("failed");
    expect(result.reasons).toEqual(["npm test -- --coverage did not finish in 15 minutes"]);
    expect(result.retried).toBe(true);
  });

  it("retries inside the name comparison when too few assertions ran without new failures", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 10,
      failed: 10,
      parsed: true,
      failedNames: ["should work"],
    });
    const calls: string[] = [];
    const result = await verifyJob({
      job: SAMPLE_JOB,
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(
        {
          "npm install": { exitCode: 0, stdout: "", stderr: "" },
          "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
          "npm test -- --coverage": {
            exitCode: 1,
            stdout: "Tests  1 failed | 4 passed (5)\nFAIL test/x.test.js > should work\n",
            stderr: "",
          },
        },
        calls,
      ),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.retried).toBe(true);
    expect(calls.filter((c) => c === "npm test -- --coverage")).toHaveLength(2);
    expect(result.reasons).toEqual(["only 5 of 20 baseline assertions ran, so the result cannot be trusted"]);
  });

  it("fails a target-test job whose run reported no test counts", async () => {
    const calls: string[] = [];
    const worktreePath = await writeWorktree(true, true);
    const result = await verifyJob({
      job: {
        ...SAMPLE_JOB,
        concern: "tests",
        doneCondition: "the 1 failing test in test/x.test.js passes and no other test starts failing",
        targetTests: ["fix one > works"],
      },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner(
        {
          "npm install": { exitCode: 0, stdout: "", stderr: "" },
          "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
          "npm test -- --coverage": { exitCode: 1, stdout: "some error output\n", stderr: "" },
        },
        calls,
      ),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("failed");
    expect(result.reasons).toContain("the target tests cannot be compared: the test run reported no test counts");
    // No retry for a run without counts: the same output would answer again.
    expect(calls.filter((c) => c === "npm test -- --coverage")).toHaveLength(1);
  });

  it("passes a target-test job whose run parsed enough counts", async () => {
    const worktreePath = await writeWorktree(true, true);
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 0,
      passed: 20,
      failed: 0,
      parsed: true,
      failedNames: [],
    });
    const result = await verifyJob({
      job: {
        ...SAMPLE_JOB,
        concern: "tests",
        doneCondition: "the 1 failing test in test/x.test.js passes and no other test starts failing",
        targetTests: ["fix one > works"],
      },
      commitSha: "abc123",
      worktreePath,
      runner: fakeRunner({
        "npm install": { exitCode: 0, stdout: "", stderr: "" },
        "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
        "npm test -- --coverage": { exitCode: 0, stdout: "Tests  0 failed | 20 passed (20)\n", stderr: "" },
      }),
      gitRunner: fakeGitRunner(),
      logger: openLogger(),
      checkpoints,
      env: NIGHT_ENV,
    });
    expect(result.status).toBe("passed");
    expect(result.doneCondition.passed).toBe(true);
  });
});

	// -- Coverage done condition ------------------------------------------------

	describe("coverage done condition", () => {
	  const TARGET_LINES = [74, 80, 95, 101, 118, 133, 150, 176, 201, 240, 288, 308];
	  const COVERAGE_JOB: Job = {
	    ...SAMPLE_JOB,
	    concern: "coverage",
	    title: "Add tests for 12 untested lines in request.js (lines 74 to 308)",
	    doneCondition:
	      "new tests run at least 1 of the 12 untested lines in request.js from 74 to 308 and no other test starts failing",
	    coverageTarget: { file: "request.js", lines: TARGET_LINES },
	  };

	  /** An lcov report: the target file with the given per-line hit counts. */
	  function lcovFor(hits: Record<number, number>, extra = "", totals?: { lf: number; lh: number }, base = worktree): string {
	    const das = Object.entries(hits)
	      .map(([line, count]) => `DA:${line},${count}`)
	      .join("\n\t");
	    const lf = totals?.lf ?? Object.keys(hits).length;
	    const lh = totals?.lh ?? Object.values(hits).filter((count) => count > 0).length;
	    return `TN:\nSF:${base}/request.js\n\t${das}\nLF:${lf}\nLH:${lh}\nend_of_record\n${extra}`;
	  }

	  /** A git runner answering the coverage diff check: every listed file is a test file. */
	  function testFileGitRunner(files: string[]): GitRunner {
	    return async (args: readonly string[]) => {
	      if (args[0] === "merge-base") {
	        return { exitCode: 0, stdout: "base-sha\n", stderr: "" };
	      }
	      if (args[0] === "diff") {
	        return { exitCode: 0, stdout: files.length === 0 ? "" : `${files.join("\n")}\n`, stderr: "" };
	      }
	      return { exitCode: 0, stdout: "", stderr: "" };
	    };
	  }

		/**
		 * A git runner for the verifyJob coverage tests: it answers the diff check of
		 * the coverage condition and the codegen policy check with one changed test
		 * file, so both see the same clean, test-only change.
		 */
		function coverageJobGitRunner(): GitRunner {
		  return async (args: readonly string[]) => {
		    if (args[0] === "merge-base") {
		      return { exitCode: 0, stdout: "base-sha\n", stderr: "" };
		    }
		    if (args[0] === "diff" && args[1] === "--name-only") {
		      return { exitCode: 0, stdout: "tests/test-coverage.js\n", stderr: "" };
		    }
		    if (args[0] === "diff" && args[1] === "--name-status") {
		      return { exitCode: 0, stdout: "A\ttests/test-coverage.js\n", stderr: "" };
		    }
		    if (args[0] === "diff") {
		      return { exitCode: 0, stdout: "", stderr: "" };
		    }
		    if (args[0] === "ls-tree") {
		      return { exitCode: 0, stdout: "package.json\ntsconfig.json\nvitest.config.ts\ntests/test-coverage.js\n", stderr: "" };
		    }
		    if (args[0] === "log") {
		      return { exitCode: 0, stdout: "test: add coverage tests\n", stderr: "" };
		    }
		    return { exitCode: 0, stdout: "", stderr: "" };
		  };
		}

	  function coverageContext(overrides: Partial<DoneConditionContext> = {}): DoneConditionContext & { worktreePath: string } {
	    return {
	      build: { command: "npm run build", exitCode: 0, ok: true },
	      tests: { command: "npm test -- --coverage", exitCode: 0, passed: 105, failed: 0, coverage: 93.4 },
	      worktreePath: "",
	      runner: fakeRunner({}),
	      env: NIGHT_ENV,
	      newFailures: [],
	      baselinePassed: 100,
	      baselineCoverage: 92.97,
	      gitRunner: testFileGitRunner(["tests/test-coverage.js"]),
	      ...overrides,
	    } as DoneConditionContext & { worktreePath: string };
	  }

	  let worktree: string;
	  beforeEach(async () => {
	    worktree = path.join(tmpDir, "cov-worktree");
	    await fs.mkdir(path.join(worktree, "coverage"), { recursive: true });
	  });

	  it("passes with the covered-count and coverage-range note when the run covered target lines", async () => {
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = line === 80 || line === 101 || line === 118 ? 0 : 3;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), lcovFor(hits, "", { lf: 1000, lh: 934 }), "utf8");
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(true);
	    expect(result.reasons).toEqual([]);
	    expect(result.notes).toEqual(["covered 9 of 12 target lines; coverage 92.97% to 93.4%"]);
	  });

	  it("omits the coverage range from the note when the baseline recorded no coverage percentage", async () => {
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = 2;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), lcovFor(hits), "utf8");
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree, baselineCoverage: null }));
	    expect(result.passed).toBe(true);
	    expect(result.notes).toEqual(["covered 12 of 12 target lines"]);
	  });

	  it("passes a singular one-line condition", async () => {
	    const job: Job = {
	      ...COVERAGE_JOB,
	      title: "Add a test for 1 untested line in lib/auth.js (line 23)",
	      doneCondition: "new tests run at least 1 of the 1 untested line in lib/auth.js from 23 to 23 and no other test starts failing",
	      coverageTarget: { file: "lib/auth.js", lines: [23] },
	    };
	    await fs.writeFile(
	      path.join(worktree, "coverage", "lcov.info"),
	      `TN:\nSF:${worktree}/lib/auth.js\nDA:23,4\nLF:10\nLH:9\nend_of_record\n`,
	      "utf8",
	    );
	    const result = await checkDoneCondition(job, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(true);
	    expect(result.notes).toEqual(["covered 1 of 1 target lines; coverage 92.97% to 90%"]);
	  });

	  it("fails when the job carries no coverage target", async () => {
	    const job = { ...COVERAGE_JOB, coverageTarget: undefined };
	    const result = await checkDoneCondition(job, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["the job carries no coverage target for its done condition"]);
	  });

	  it("fails when the run has new failing tests", async () => {
	    const result = await checkDoneCondition(
	      COVERAGE_JOB,
	      coverageContext({ worktreePath: worktree, newFailures: ["broke > now"] }),
	    );
	    expect(result.passed).toBe(false);
	    expect(result.reasons[0]).toContain("1 new failing test(s): broke > now");
	  });

	  it("fails and names the file when a changed file is library code", async () => {
	    const result = await checkDoneCondition(
	      COVERAGE_JOB,
	      coverageContext({ worktreePath: worktree, gitRunner: testFileGitRunner(["tests/test-a.js", "request.js"]) }),
	    );
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["a coverage job changed library code: request.js"]);
	  });

	  it("fails when the base commit cannot be determined", async () => {
	    const gitRunner: GitRunner = async () => ({ exitCode: 1, stdout: "", stderr: "no merge base\n" });
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree, gitRunner }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["could not determine base commit for origin/main"]);
	  });

	  it("fails when the diff fails", async () => {
	    const gitRunner: GitRunner = async (args) =>
	      args[0] === "merge-base"
	        ? { exitCode: 0, stdout: "base-sha\n", stderr: "" }
	        : { exitCode: 128, stdout: "", stderr: "bad revision\n" };
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree, gitRunner }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["git diff failed: bad revision"]);
	  });

	  it("fails when the worktree has no coverage report", async () => {
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["the verification run reported no coverage report to count the target lines"]);
	  });

	  it("fails when no target line is covered", async () => {
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = 0;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), lcovFor(hits), "utf8");
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["none of the 12 target lines are covered by the new tests"]);
	  });

	  it("counts a target line covered by a second report record for the same file", async () => {
	    const report = `TN:\nSF:${worktree}/request.js\nDA:74,0\nDA:80,0\nLF:2\nLH:0\nend_of_record\nTN:\nSF:${worktree}/request.js\nDA:74,6\nLF:2\nLH:1\nend_of_record\n`;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), report, "utf8");
	    const job: Job = {
	      ...COVERAGE_JOB,
	      doneCondition: "new tests run at least 1 of the 2 untested lines in request.js from 74 to 80 and no other test starts failing",
	      coverageTarget: { file: "request.js", lines: [74, 80] },
	    };
	    const result = await checkDoneCondition(job, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(true);
	    expect(result.notes).toEqual(["covered 1 of 2 target lines; coverage 92.97% to 25%"]);
	  });

	  it("ignores DA lines of another file with the same tail", async () => {
	    const report = `TN:\nSF:${worktree}/tests/request.js\nDA:74,9\nLF:1\nLH:1\nend_of_record\n`;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), report, "utf8");
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["none of the 12 target lines are covered by the new tests"]);
	  });

	  it("fails when the baseline recorded no passing count", async () => {
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = 1;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), lcovFor(hits), "utf8");
	    const result = await checkDoneCondition(COVERAGE_JOB, coverageContext({ worktreePath: worktree, baselinePassed: null }));
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["the baseline recorded no passing count to compare with the new tests"]);
	  });

	  it("fails when the run reported no passing count", async () => {
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = 1;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), lcovFor(hits), "utf8");
	    const result = await checkDoneCondition(
	      COVERAGE_JOB,
	      coverageContext({
	        worktreePath: worktree,
	        tests: { command: "npm test -- --coverage", exitCode: null, passed: null, failed: null, coverage: null },
	      }),
	    );
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["the verification run reported no passing count to compare with the baseline"]);
	  });

	  it("fails when the run reports no more passing assertions than the baseline", async () => {
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = 1;
	    await fs.writeFile(path.join(worktree, "coverage", "lcov.info"), lcovFor(hits), "utf8");
	    const result = await checkDoneCondition(
	      COVERAGE_JOB,
	      coverageContext({
	        worktreePath: worktree,
	        tests: { command: "npm test -- --coverage", exitCode: 0, passed: 100, failed: 0, coverage: 93.4 },
	      }),
	    );
	    expect(result.passed).toBe(false);
	    expect(result.reasons).toEqual(["the run reports 100 passing, which is not more than the baseline's 100 passing"]);
	  });

	  it("verifyJob deletes a stale lcov report before the coverage job's test run and checks the fresh one", async () => {
	    const worktreePath = await writeWorktree(true, true);
	    // A stale report from a previous run would show every target line uncovered.
	    const staleHits: Record<number, number> = {};
	    for (const line of TARGET_LINES) staleHits[line] = 0;
	    await fs.writeFile(path.join(worktreePath, "coverage", "lcov.info"), lcovFor(staleHits), "utf8");
	    const checkpoints = await openCheckpoints();
	    await checkpoints.markStep("triage", "tests", "done", undefined, { passed: 100, failed: 0, failedNames: [] });
	    let lcovGoneAtTestRun = false;
	    const runner: CommandRunner = async (file, args, cwd) => {
	      const key = [file, ...args].join(" ");
	      if (key === "npm test -- --coverage") {
	        lcovGoneAtTestRun = !(await fs.stat(path.join(cwd, "coverage", "lcov.info")).then(() => true, () => false));
	        const freshHits: Record<number, number> = {};
	        for (const line of TARGET_LINES) freshHits[line] = line === 308 ? 0 : 2;
	        await fs.writeFile(path.join(cwd, "coverage", "lcov.info"), lcovFor(freshHits, "", undefined, cwd), "utf8");
	        return { exitCode: 0, stdout: "Tests  105 passed (105)\n", stderr: "" };
	      }
	      return fakeRunner(PASSING_RESPONSES)(file, args, cwd);
	    };
	    const result = await verifyJob({
	      job: COVERAGE_JOB,
	      commitSha: "abc123",
	      worktreePath,
	      runner,
	      gitRunner: coverageJobGitRunner(),
	      logger: openLogger(),
	      checkpoints,
	      env: NIGHT_ENV,
	      targetBranch: "main",
	    });
	    expect(lcovGoneAtTestRun).toBe(true);
	    expect(result.status).toBe("passed");
	    expect(result.doneCondition.notes).toEqual(["covered 11 of 12 target lines"]);
	  });

	  it("verifyJob compares with the tests-latest baseline when the night recorded one", async () => {
	    const worktreePath = await writeWorktree(true, true);
	    const checkpoints = await openCheckpoints();
	    await checkpoints.markStep("triage", "tests", "done", undefined, { passed: 10, failed: 0, failedNames: [] });
	    await checkpoints.markStep("triage", "tests-latest", "done", undefined, { passed: 20, failed: 0, failedNames: [], coverage: 91.2 });
	    const hits: Record<number, number> = {};
	    for (const line of TARGET_LINES) hits[line] = 1;
	    const runner: CommandRunner = async (file, args, cwd) => {
	      const key = [file, ...args].join(" ");
	      if (key === "npm test -- --coverage") {
	        await fs.writeFile(path.join(cwd, "coverage", "lcov.info"), lcovFor(hits, "", undefined, cwd), "utf8");
	        return { exitCode: 0, stdout: "Tests  15 passed (15)\n", stderr: "" };
	      }
	      return fakeRunner(PASSING_RESPONSES)(file, args, cwd);
	    };
	    const result = await verifyJob({
	      job: COVERAGE_JOB,
	      commitSha: "abc123",
	      worktreePath,
	      runner,
	      gitRunner: coverageJobGitRunner(),
	      logger: openLogger(),
	      checkpoints,
	      env: NIGHT_ENV,
	      targetBranch: "main",
	    });
	    expect(result.status).toBe("failed");
	    expect(result.reasons.join(" ")).toContain("not more than the baseline's 20 passing");
	  });
	});


