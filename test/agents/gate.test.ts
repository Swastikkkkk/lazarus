import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GATE_AGENT,
  GATE_POLL_INTERVAL_MS,
  GATE_TIMEOUT_MS,
  MERGE_AGENT,
  buildSonarScannerArgs,
  extractAnalysisUrl,
  mergeJob,
  pollQualityGate,
  redact,
  runGate,
  runScannerCommand,
  type CommandOutcome,
  type GateResult,
  type MergeResult,
  type QualityGatePollOptions,
  type QualityGatePollResult,
  type ScannerCommandOptions,
  type ScannerCommandRunner,
  type VerificationResult,
} from "../../src/agents/gate.js";
import type { Job } from "../../src/agents/planner.js";
import type { GitOutcome, GitRunner } from "../../src/agents/surgeon.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-gate-"));
  previousOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega-home");
});

afterEach(async () => {
  vi.useRealTimers();
  if (previousOmegaHome === undefined) {
    delete process.env.OMEGA_HOME;
  } else {
    process.env.OMEGA_HOME = previousOmegaHome;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
});

// -- fixtures ----------------------------------------------------------------

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");

const NIGHT_ENV = {
  SONAR_TOKEN: "test-token",
  SONAR_ORGANIZATION: "test-org",
  SONAR_PROJECT_KEY_PATIENT: "test-org_request",
};

const SAMPLE_JOB: Job = {
  id: "J01",
  concern: "security",
  title: "Upgrade tough-cookie",
  doneCondition: "npm audit reports no advisories for tough-cookie",
  branch: "lazarus/job-J01",
  tirionPrompt: "prompt",
};

const COMMIT_SHA = "abc123def456";

const PASSING_VERIFICATION: VerificationResult = {
  jobId: SAMPLE_JOB.id,
  commitSha: COMMIT_SHA,
  status: "passed",
  passed: true,
  build: { command: "npm run build", exitCode: 0, ok: true },
  tests: { command: "npm test -- --coverage", exitCode: 0, passed: 5, failed: 0, coverage: 83.33 },
  coverage: 83.33,
  doneCondition: { passed: true, reasons: [] },
  reasons: [],
};

const PASSING_GATE: GateResult = {
  jobId: SAMPLE_JOB.id,
  branch: SAMPLE_JOB.branch,
  status: "OK",
  projectStatus: "OK",
  passed: true,
  conditions: [],
  failingConditions: [],
  analysisUrl: null,
  reasons: [],
};

const OK_CONDITIONS = [
  {
    status: "OK",
    metricKey: "new_coverage",
    metricName: "Coverage on New Code",
    comparator: "GT",
    actualValue: "83.3",
    errorThreshold: "80",
  },
];

const workspaceDir = () => path.join(tmpDir, "workspace");
const worktreePath = () => path.join(workspaceDir(), "worktrees", SAMPLE_JOB.id);
const targetPath = () => path.join(workspaceDir(), "target");

async function writeWorktree(): Promise<string> {
  await fs.mkdir(worktreePath(), { recursive: true });
  return worktreePath();
}

function openLogger() {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

function openCheckpoints() {
  return CheckpointStore.open({
    statePath: path.join(tmpDir, "state", "night.json"),
    runId: "night-test",
    now: FIXED_NOW,
    onRecoveryIssue: () => {},
  });
}

interface LoggedEvent {
  ts: string;
  agent: string;
  event: string;
  job?: string;
  detail?: unknown;
}

async function readEvents(logger: JsonlLogger): Promise<LoggedEvent[]> {
  const text = await fs.readFile(logger.jsonlPath, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as LoggedEvent);
}

// -- fakes -------------------------------------------------------------------

interface ScannerCall {
  file: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  inheritEnv: boolean;
  shell: boolean;
}

function fakeScanner(outcome: Partial<CommandOutcome> = {}) {
  const calls: ScannerCall[] = [];
  const runner: ScannerCommandRunner = async (file, args, options) => {
    calls.push({
      file,
      args: [...args],
      cwd: options.cwd,
      env: { ...options.env },
      inheritEnv: options.inheritEnv,
      shell: options.shell,
    });
    return { exitCode: 0, stdout: "", stderr: "", ...outcome };
  };
  return { runner, calls };
}

function gateResponse(status: string, conditions: unknown[] = []): Response {
  return new Response(JSON.stringify({ projectStatus: { status, conditions } }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function fakeFetch(...responses: Array<() => Response>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    const factory = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return factory();
  });
  return { fetchImpl, calls };
}

interface GitCall {
  args: string[];
  cwd: string;
}

function fakeGit(
  options: {
    ancestorExitCode?: number;
    mergeExitCode?: number;
    mergeStderr?: string;
    pushExitCode?: number;
  } = {},
) {
  const calls: GitCall[] = [];
  const runner: GitRunner = async (args, cwd) => {
    calls.push({ args: [...args], cwd });
    const outcome = (exitCode = 0, stderr = ""): GitOutcome => ({ exitCode, stdout: "", stderr });
    if (args[0] === "merge-base") {
      return outcome(options.ancestorExitCode ?? 1);
    }
    if (args[0] === "merge" && args[1] === "--abort") {
      return outcome(0);
    }
    if (args[0] === "merge") {
      return outcome(options.mergeExitCode ?? 0, options.mergeStderr ?? "");
    }
    if (args[0] === "push") {
      return outcome(options.pushExitCode ?? 0);
    }
    return outcome(0);
  };
  return { runner, calls };
}

// -- buildSonarScannerArgs ---------------------------------------------------

describe("buildSonarScannerArgs", () => {
  it("builds the scanner arguments from the project, organization and branch", () => {
    expect(
      buildSonarScannerArgs({
        projectKey: "test-org_request",
        organization: "test-org",
        branch: "lazarus/job-J01",
      }),
    ).toEqual([
      "-Dsonar.projectKey=test-org_request",
      "-Dsonar.organization=test-org",
      "-Dsonar.branch.name=lazarus/job-J01",
    ]);
  });

  it("passes the lcov report path only when given", () => {
    const withLcov = buildSonarScannerArgs({ projectKey: "k", organization: "o", branch: "b", lcovReportPath: "coverage/lcov.info" });
    expect(withLcov).toContain("-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info");
    const withoutLcov = buildSonarScannerArgs({ projectKey: "k", organization: "o", branch: "b" });
    expect(withoutLcov.some((arg) => arg.startsWith("-Dsonar.javascript.lcov.reportPaths="))).toBe(false);
  });

  it("adds coverage exclusions only when the patient configures them", () => {
    const withExclusions = buildSonarScannerArgs({
      projectKey: "k",
      organization: "o",
      branch: "b",
      coverageExclusions: "**/*.spec.ts",
    });
    expect(withExclusions).toContain("-Dsonar.coverage.exclusions=**/*.spec.ts");
    const withoutExclusions = buildSonarScannerArgs({
      projectKey: "k",
      organization: "o",
      branch: "b",
      coverageExclusions: "   ",
    });
    expect(withoutExclusions.some((arg) => arg.startsWith("-Dsonar.coverage.exclusions="))).toBe(
      false,
    );
  });

  it("includes sonar.sources and sonar.tests when both are provided", () => {
    const args = buildSonarScannerArgs({
      projectKey: "k",
      organization: "o",
      branch: "b",
      sources: "index.js,request.js,lib",
      tests: "tests",
    });
    expect(args).toContain("-Dsonar.sources=index.js,request.js,lib");
    expect(args).toContain("-Dsonar.tests=tests");
  });

  it("omits sonar.sources and sonar.tests when neither is provided", () => {
    const args = buildSonarScannerArgs({ projectKey: "k", organization: "o", branch: "b" });
    expect(args.some((a) => a.startsWith("-Dsonar.sources="))).toBe(false);
    expect(args.some((a) => a.startsWith("-Dsonar.tests="))).toBe(false);
  });

  it("omits sonar.sources and sonar.tests when both are blank", () => {
    const args = buildSonarScannerArgs({ projectKey: "k", organization: "o", branch: "b", sources: "  ", tests: "  " });
    expect(args.some((a) => a.startsWith("-Dsonar.sources="))).toBe(false);
    expect(args.some((a) => a.startsWith("-Dsonar.tests="))).toBe(false);
  });
});

// -- redact ------------------------------------------------------------------

describe("redact", () => {
  it("replaces every token occurrence with ***", () => {
    expect(redact("token secret-token in stdout and secret-token in stderr", "secret-token")).toBe(
      "token *** in stdout and *** in stderr",
    );
  });

  it("leaves text alone when the token is empty", () => {
    expect(redact("nothing to hide", "")).toBe("nothing to hide");
  });
});

// -- extractAnalysisUrl ------------------------------------------------------

describe("extractAnalysisUrl", () => {
  it("prefers the dashboard link printed by the scanner", () => {
    const url = extractAnalysisUrl(
      "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
      "test-org_request",
      "lazarus/job-J01",
    );
    expect(url).toBe("https://sonarcloud.io/dashboard?id=test-org_request");
  });

  it("builds the dashboard link from the project key and branch", () => {
    const url = extractAnalysisUrl("", "test-org_request", "lazarus/job-J01", "https://sonarcloud.io/");
    expect(url).toBe("https://sonarcloud.io/dashboard?id=test-org_request&branch=lazarus%2Fjob-J01");
  });
});

// -- runGate -----------------------------------------------------------------

describe("runGate", () => {
  it("passes an OK quality gate and records the analysis", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints,
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(result.projectStatus).toBe("OK");
    expect(result.failingConditions).toEqual([]);
    expect(result.conditions).toEqual(OK_CONDITIONS);
    expect(result.analysisUrl).toBe("https://sonarcloud.io/dashboard?id=test-org_request");
    expect(result.reasons).toEqual([]);

    // The scanner runs in the job worktree; the token travels in the
    // environment only, never as an argument.
    expect(scanner.calls).toHaveLength(1);
    const scannerCall = scanner.calls[0]!;
    expect(scannerCall.file).toBe("sonar-scanner");
    expect(scannerCall.cwd).toBe(worktreePath());
    expect(scannerCall.args).toContain("-Dsonar.projectKey=test-org_request");
    expect(scannerCall.args).toContain("-Dsonar.organization=test-org");
    expect(scannerCall.args).toContain("-Dsonar.branch.name=lazarus/job-J01");
    expect(
      scannerCall.args.some((arg) => arg.startsWith("-Dsonar.coverage.exclusions=")),
    ).toBe(false);
    expect(scannerCall.args.join(" ")).not.toContain("test-token");
    expect(scannerCall.env.SONAR_TOKEN).toBe("test-token");
    expect(scannerCall.inheritEnv).toBe(false);
    expect(scannerCall.shell).toBe(false);

    // The quality gate is polled on the web API with the bearer token.
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0]!.url);
    expect(url.pathname).toBe("/api/qualitygates/project_status");
    expect(url.searchParams.get("projectKey")).toBe("test-org_request");
    expect(url.searchParams.get("branch")).toBe("lazarus/job-J01");
    expect(calls[0]!.init?.method).toBe("GET");
    expect(new Headers(calls[0]!.init?.headers).get("Authorization")).toBe("Bearer test-token");

    await logger.flush();
    expect((await readEvents(logger)).map((event) => event.event)).toEqual(["gate.result"]);
    const records = await checkpoints.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ jobId: GATE_AGENT, step: SAMPLE_JOB.id, status: "done" });
  });

  it("passes the coverage report to the scanner when coverage/lcov.info exists", async () => {
    await writeWorktree();
    await fs.mkdir(path.join(worktreePath(), "coverage"), { recursive: true });
    await fs.writeFile(path.join(worktreePath(), "coverage", "lcov.info"), "LF:10\nLH:5\n", "utf8");
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(scanner.calls[0]!.args).toContain("-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info");
  });

  it("does not pass a coverage report when coverage/lcov.info is missing", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(scanner.calls[0]!.args.some((arg) => arg.startsWith("-Dsonar.javascript.lcov.reportPaths="))).toBe(false);
  });

  it("passes sonar.sources and sonar.tests from env to the scanner", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_SOURCES: "index.js,request.js,lib", LAZARUS_SONAR_TESTS: "tests" },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(scanner.calls[0]!.args).toContain("-Dsonar.sources=index.js,request.js,lib");
    expect(scanner.calls[0]!.args).toContain("-Dsonar.tests=tests");
  });

  it("omits sonar.sources and sonar.tests when env vars are not set", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(scanner.calls[0]!.args.some((a) => a.startsWith("-Dsonar.sources="))).toBe(false);
    expect(scanner.calls[0]!.args.some((a) => a.startsWith("-Dsonar.tests="))).toBe(false);
  });

  it("omits sonar.sources and sonar.tests when env vars are blank", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_SOURCES: "  ", LAZARUS_SONAR_TESTS: "  " },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(scanner.calls[0]!.args.some((a) => a.startsWith("-Dsonar.sources="))).toBe(false);
    expect(scanner.calls[0]!.args.some((a) => a.startsWith("-Dsonar.tests="))).toBe(false);
  });

  it("fails a gate ERROR with its failing conditions", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() =>
      gateResponse("ERROR", [
        {
          status: "ERROR",
          metricKey: "new_coverage",
          error: "Coverage on new code 42.0% is less than 80",
        },
      ]),
    );
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints,
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("ERROR");
    expect(result.failingConditions).toHaveLength(1);
    expect(result.failingConditions[0]!.metricKey).toBe("new_coverage");
    expect(result.reasons).toEqual(["Coverage on new code 42.0% is less than 80"]);

    await logger.flush();
    expect((await readEvents(logger)).map((event) => event.event)).toEqual([
      "gate.result",
      "job.rejected",
    ]);
    const records = await checkpoints.load();
    expect(records[0]).toMatchObject({ jobId: GATE_AGENT, step: SAMPLE_JOB.id, status: "failed" });
  });

  it("retries HTTP errors and pending statuses until the gate settles", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => new Response("server error", { status: 500 }),
      () => gateResponse("PENDING"),
      () => gateResponse("OK"),
    );
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
      },
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([GATE_POLL_INTERVAL_MS, GATE_POLL_INTERVAL_MS]);
  });

  it("times out when the gate never settles", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("PENDING"));

    // Fake only the clock and timers the poll loop uses; faking the whole set
    // (nextTick, queueMicrotask) stalls undici's response body reading.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const pending = runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });
    // Let the real-fs setup settle so the first poll's sleep timer is pending
    // before the fake clock starts to run, then run out the whole window.
    while (calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(GATE_TIMEOUT_MS + GATE_POLL_INTERVAL_MS);
    const result = await pending;

    expect(result.passed).toBe(false);
    expect(result.status).toBe("TIMEOUT");
    expect(result.projectStatus).toBe(null);
    expect(result.reasons[0]).toContain("did not settle within 20 minutes");
    expect(calls.length).toBeGreaterThan(1);
  });

  it("fails when the SonarQube configuration is missing", async () => {
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));
    const logger = openLogger();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: {},
      runner: scanner.runner,
      fetchImpl,
      logger,
    });

    expect(result.status).toBe("MISSING_CONFIG");
    expect(result.passed).toBe(false);
    for (const name of ["SONAR_TOKEN", "SONAR_ORGANIZATION", "SONAR_PROJECT_KEY_PATIENT"]) {
      expect(result.reasons[0]).toContain(name);
    }
    expect(scanner.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
    await logger.flush();
    expect((await readEvents(logger)).map((event) => event.event)).toEqual([
      "gate.result",
      "job.rejected",
    ]);
  });

  it("fails when sonar-scanner exits non-zero and redacts the token", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      exitCode: 1,
      stderr: "Not authorized. Token test-token was rejected.\n",
    });
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.status).toBe("SCANNER_ERROR");
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("exited with code 1");
    expect(result.reasons[0]).toContain("***");
    expect(result.reasons.join("\n")).not.toContain("test-token");
    expect(calls).toHaveLength(0);
  });

  // Night-50546059890 J09: the scanner left .scannerwork in the job worktree
  // and the next attempt committed it. The gate removes it after every scan.
  it("removes the scanner's .scannerwork folder from the worktree after a passing scan", async () => {
    const worktree = await writeWorktree();
    await fs.mkdir(path.join(worktree, ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(worktree, ".scannerwork", ".sonar_lock"), "", "utf8");
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    await expect(fs.access(path.join(worktree, ".scannerwork"))).rejects.toThrow();
  });

  it("removes the scanner's .scannerwork folder from the worktree after a failing scan", async () => {
    const worktree = await writeWorktree();
    await fs.mkdir(path.join(worktree, ".scannerwork"), { recursive: true });
    const scanner = fakeScanner({ exitCode: 1, stderr: "scanner died" });
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.status).toBe("SCANNER_ERROR");
    expect(calls).toHaveLength(0);
    await expect(fs.access(path.join(worktree, ".scannerwork"))).rejects.toThrow();
  });

  it("forwards the patient's own coverage exclusions to the scanner", async () => {
    const worktree = await writeWorktree();
    await fs.writeFile(
      path.join(worktree, "sonar-project.properties"),
      "sonar.projectKey=patient\nsonar.coverage.exclusions=**/*.spec.ts, dist/**\n",
      "utf8",
    );
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    expect(scanner.calls[0]!.args).toContain("-Dsonar.coverage.exclusions=**/*.spec.ts, dist/**");
  });

  it("returns the finished gate from the checkpoint on resume", async () => {
    const checkpoints = await openCheckpoints();
    const cached: GateResult = { ...PASSING_GATE };
    // Gate records are keyed jobId=<agent>, step=<job id> (the Verifier's convention).
    await checkpoints.markStep(GATE_AGENT, SAMPLE_JOB.id, "done", undefined, cached);
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      checkpoints,
    });

    expect(result).toEqual(cached);
    expect(scanner.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("tags a job needs-human when the gate fails a second time", async () => {
    await writeWorktree();
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep(GATE_AGENT, SAMPLE_JOB.id, "failed");
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("ERROR"));
    const logger = openLogger();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints,
    });

    expect(result.passed).toBe(false);
    await logger.flush();
    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual([
      "gate.result",
      "job.rejected",
      "job.needs_human",
    ]);
    expect(events.every((event) => event.job === "J01")).toBe(true);
    expect(events[2]!.detail).toMatchObject({ reason: "gate failed twice" });
  });
});

// -- mergeJob ----------------------------------------------------------------

describe("mergeJob", () => {
  it("merges with --no-ff and the gate-passed message", async () => {
    const git = fakeGit();
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
      logger,
      checkpoints,
    });

    expect(result.status).toBe("merged");
    expect(result.passed).toBe(true);
    expect(result.merged).toBe(true);
    expect(result.alreadyMerged).toBe(false);
    expect(result.pushed).toBe(false);
    expect(result.reasons).toEqual([]);
    expect(git.calls).toEqual([
      { args: ["merge-base", "--is-ancestor", COMMIT_SHA, "main"], cwd: targetPath() },
      {
        args: [
          "merge",
          "--no-ff",
          "lazarus/job-J01",
          "-m",
          "merge job J01: Upgrade tough-cookie (gate passed)",
        ],
        cwd: targetPath(),
      },
    ]);

    await logger.flush();
    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual(["job.merged"]);
    expect(events[0]!.job).toBe("J01");
    const records = await checkpoints.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ jobId: MERGE_AGENT, step: SAMPLE_JOB.id, status: "done" });
  });

  it("pushes the target branch when PUSH_PATIENT is true, never with force", async () => {
    const git = fakeGit();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, PUSH_PATIENT: "true" },
      gitRunner: git.runner,
    });

    expect(result.pushed).toBe(true);
    const pushIndex = git.calls.findIndex((call) => call.args[0] === "push");
    expect(pushIndex).toBeGreaterThan(0);
    expect(git.calls[pushIndex]!.args).toEqual(["push", "origin", "main"]);
    expect(git.calls.some((call) => call.args.includes("--force"))).toBe(false);
    // The push happens after the merge.
    expect(git.calls[pushIndex - 1]!.args[0]).toBe("merge");
  });

  it("does not push when PUSH_PATIENT is not true", async () => {
    for (const value of ["false", "", undefined]) {
      const git = fakeGit();
      const result = await mergeJob({
        job: SAMPLE_JOB,
        verification: PASSING_VERIFICATION,
        gate: PASSING_GATE,
        commitSha: COMMIT_SHA,
        targetBranch: "main",
        workspaceDir: workspaceDir(),
        env: { ...NIGHT_ENV, ...(value === undefined ? {} : { PUSH_PATIENT: value }) },
        gitRunner: git.runner,
      });
      expect(result.pushed).toBe(false);
      expect(git.calls.some((call) => call.args[0] === "push")).toBe(false);
    }
  });

  it("skips the merge when the commit is already on the target branch", async () => {
    const git = fakeGit({ ancestorExitCode: 0 });
    const checkpoints = await openCheckpoints();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, PUSH_PATIENT: "true" },
      gitRunner: git.runner,
      checkpoints,
    });

    expect(result.status).toBe("already_merged");
    expect(result.passed).toBe(true);
    expect(result.merged).toBe(false);
    expect(result.alreadyMerged).toBe(true);
    expect(git.calls.some((call) => call.args[0] === "merge" && call.args[1] === "--no-ff")).toBe(
      false,
    );
    // The push still reconciles origin with the local target branch.
    expect(git.calls.some((call) => call.args.join(" ") === "push origin main")).toBe(true);
    const records = await checkpoints.load();
    expect(records[0]).toMatchObject({ jobId: MERGE_AGENT, step: SAMPLE_JOB.id, status: "done" });
  });

  it("aborts the merge and fails the job on a merge conflict", async () => {
    const git = fakeGit({
      mergeExitCode: 1,
      mergeStderr: "CONFLICT (content): Merge conflict in index.js\n",
    });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
      logger,
      checkpoints,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.merged).toBe(false);
    expect(result.pushed).toBe(false);
    expect(result.reasons[0]).toContain("CONFLICT");
    expect(git.calls.map((call) => call.args.join(" "))).toContain("merge --abort");
    expect(git.calls.some((call) => call.args[0] === "push")).toBe(false);

    await logger.flush();
    expect((await readEvents(logger)).map((event) => event.event)).toEqual(["job.rejected"]);
    const records = await checkpoints.load();
    expect(records[0]).toMatchObject({ jobId: MERGE_AGENT, step: SAMPLE_JOB.id, status: "failed" });
  });

  it("fails when the already-merged check itself errors", async () => {
    const git = fakeGit({ ancestorExitCode: 128 });

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
    });

    expect(result.status).toBe("failed");
    expect(result.reasons[0]).toContain("could not check whether");
    expect(git.calls.some((call) => call.args[0] === "merge")).toBe(false);
  });

  it("refuses to merge when the verification failed", async () => {
    const git = fakeGit();
    const failedVerification: VerificationResult = {
      ...PASSING_VERIFICATION,
      status: "failed",
      passed: false,
      reasons: ["npm run build exited with code 1"],
    };

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: failedVerification,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.reasons).toContain("verification did not pass");
    expect(result.reasons).toContain("npm run build exited with code 1");
    expect(git.calls).toHaveLength(0);
  });

  it("refuses to merge when the gate failed", async () => {
    const git = fakeGit();
    const failedGate: GateResult = {
      ...PASSING_GATE,
      status: "ERROR",
      passed: false,
      reasons: ["Coverage on new code 42.0% is less than 80"],
    };

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: failedGate,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
    });

    expect(result.status).toBe("failed");
    expect(result.reasons).toContain("quality gate did not pass");
    expect(git.calls).toHaveLength(0);
  });

  it("returns the finished merge from the checkpoint on resume", async () => {
    const checkpoints = await openCheckpoints();
    const cached: MergeResult = {
      jobId: SAMPLE_JOB.id,
      branch: SAMPLE_JOB.branch,
      commitSha: COMMIT_SHA,
      status: "merged",
      passed: true,
      merged: true,
      alreadyMerged: false,
      pushed: true,
      reasons: [],
    };
    await checkpoints.markStep(MERGE_AGENT, SAMPLE_JOB.id, "done", COMMIT_SHA, cached);
    const git = fakeGit();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, PUSH_PATIENT: "true" },
      gitRunner: git.runner,
      checkpoints,
    });

    expect(result).toEqual(cached);
    expect(git.calls).toHaveLength(0);
  });
});

// -- Additional runGate branches ---------------------------------------------

describe("runGate additional branches", () => {
  it("fails when only SONAR_TOKEN is missing", async () => {
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));
    const logger = openLogger();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { SONAR_ORGANIZATION: "test-org", SONAR_PROJECT_KEY_PATIENT: "test-org_request" },
      runner: scanner.runner,
      fetchImpl,
      logger,
    });

    expect(result.status).toBe("MISSING_CONFIG");
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SONAR_TOKEN");
    expect(scanner.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("fails when only SONAR_ORGANIZATION is missing", async () => {
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));
    const logger = openLogger();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { SONAR_TOKEN: "test-token", SONAR_PROJECT_KEY_PATIENT: "test-org_request" },
      runner: scanner.runner,
      fetchImpl,
      logger,
    });

    expect(result.status).toBe("MISSING_CONFIG");
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SONAR_ORGANIZATION");
    expect(scanner.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("fails when only SONAR_PROJECT_KEY_PATIENT is missing", async () => {
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK"));
    const logger = openLogger();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { SONAR_TOKEN: "test-token", SONAR_ORGANIZATION: "test-org" },
      runner: scanner.runner,
      fetchImpl,
      logger,
    });

    expect(result.status).toBe("MISSING_CONFIG");
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SONAR_PROJECT_KEY_PATIENT");
    expect(scanner.calls).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it("fails when sonar-scanner throws an exception", async () => {
    await writeWorktree();
    const runner = vi.fn(async () => { throw new Error("ENOENT: no such file"); });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner,
      fetchImpl,
    });

    expect(result.status).toBe("SCANNER_ERROR");
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("exited with code null");
    expect(result.reasons[0]).toContain("ENOENT");
  });

  it("handles quality gate ERROR status with error details", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() =>
      gateResponse("ERROR", [
        { status: "ERROR", metricKey: "new_coverage", error: "Coverage on new code 42.0% is less than 80" },
        { status: "ERROR", metricKey: "new_bugs", error: "New bugs > 0" },
      ])
    );
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints,
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("ERROR");
    expect(result.failingConditions).toHaveLength(2);
    expect(result.reasons).toEqual(["Coverage on new code 42.0% is less than 80", "New bugs > 0"]);
  });

  it("handles quality gate PENDING then OK", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => gateResponse("PENDING"),
      () => gateResponse("OK", OK_CONDITIONS),
    );
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      sleep: async (ms) => { sleeps.push(ms); },
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([GATE_POLL_INTERVAL_MS]);
  });

  

  it("handles network error during quality gate polling", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => { throw new Error("network down"); },
      () => gateResponse("OK", OK_CONDITIONS),
    );
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      sleep: async (ms) => { sleeps.push(ms); },
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(calls).toHaveLength(2);
  });

  it("times out when quality gate never settles", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("PENDING"));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const pending = runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });
    while (calls.length === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(GATE_TIMEOUT_MS + GATE_POLL_INTERVAL_MS);
    const result = await pending;

    expect(result.passed).toBe(false);
    expect(result.status).toBe("TIMEOUT");
    expect(result.projectStatus).toBe(null);
    expect(result.reasons[0]).toContain("did not settle within");
    expect(calls.length).toBeGreaterThan(1);
    vi.useRealTimers();
  });

  it("extracts analysis URL from scanner output with baseUrl", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://custom.sonarqube.com/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      baseUrl: "https://custom.sonarqube.com",
    });

    expect(result.analysisUrl).toBe("https://custom.sonarqube.com/dashboard?id=test-org_request");
  });

  it("builds analysis URL from baseUrl when scanner does not provide one", async () => {
    await writeWorktree();
    const scanner = fakeScanner({ stdout: "" });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      baseUrl: "https://custom.sonarqube.com/",
    });

    expect(result.analysisUrl).toBe("https://custom.sonarqube.com/dashboard?id=test-org_request&branch=lazarus%2Fjob-J01");
  });

  it("redacts token from scanner stderr", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      exitCode: 1,
      stderr: "Error with token secret-token in message",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, SONAR_TOKEN: "secret-token" },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.reasons[0]).toContain("***");
    expect(result.reasons[0]).not.toContain("secret-token");
  });

  it("handles empty coverage exclusions from sonar-project.properties", async () => {
    const worktree = await writeWorktree();
    await fs.writeFile(
      path.join(worktree, "sonar-project.properties"),
      "sonar.projectKey=patient\nsonar.coverage.exclusions=   \n",
      "utf8",
    );
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    expect(scanner.calls[0]!.args.some((arg) => arg.startsWith("-Dsonar.coverage.exclusions="))).toBe(false);
  });

  it("handles missing sonar-project.properties gracefully", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(() => gateResponse("OK"));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    expect(scanner.calls[0]!.args.some((arg) => arg.startsWith("-Dsonar.coverage.exclusions="))).toBe(false);
  });

  // -- CE task and analysisId polling -----------------------------------------

  it("fails fast on 4xx error from quality gate API with error message", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() =>
      new Response(JSON.stringify({ errors: [{ msg: "Project not found" }] }), {
        status: 404,
        headers: { "content-type": "application/json" },
      })
    );

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.status).toBe("ERROR_HTTP");
    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("HTTP 404");
    expect(result.reasons[0]).toContain("Project not found");
    expect(calls).toHaveLength(1);
  });

  it("retries on 5xx then succeeds", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => new Response("server error", { status: 503 }),
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      sleep: async (ms) => { sleeps.push(ms); },
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([GATE_POLL_INTERVAL_MS]);
  });

  it("polls CE task then quality gate by analysisId when report-task.txt exists", async () => {
    await writeWorktree();
    await fs.mkdir(path.join(worktreePath(), ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(worktreePath(), ".scannerwork", "report-task.txt"), "ceTaskId=ABC123\n", "utf8");
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      // CE task poll: first PENDING, then SUCCESS
      () => new Response(JSON.stringify({ task: { status: "PENDING" } }), { status: 200, headers: { "content-type": "application/json" } }),
      () => new Response(JSON.stringify({ task: { status: "SUCCESS", analysisId: "ANALYSIS123" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // Quality gate poll by analysisId
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      sleep: async (ms) => { sleeps.push(ms); },
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(result.ceTaskId).toBe("ABC123");
    expect(result.analysisId).toBe("ANALYSIS123");
    // Should call CE task API twice and quality gate API once
    expect(calls).toHaveLength(3);
    const ceCalls = calls.filter((c) => c.url.includes("/api/ce/task"));
    const qgCalls = calls.filter((c) => c.url.includes("/api/qualitygates/project_status"));
    expect(ceCalls).toHaveLength(2);
    expect(qgCalls).toHaveLength(1);
    const qgUrl = new URL(qgCalls[0]!.url);
    expect(qgUrl.searchParams.get("analysisId")).toBe("ANALYSIS123");
    expect(qgUrl.searchParams.has("projectKey")).toBe(false);
    expect(sleeps.length).toBeGreaterThan(0);
  });

  it("fails with CE_FAILED when CE task fails", async () => {
    await writeWorktree();
    await fs.mkdir(path.join(worktreePath(), ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(worktreePath(), ".scannerwork", "report-task.txt"), "ceTaskId=ABC123\n", "utf8");
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => new Response(JSON.stringify({ task: { status: "FAILED", errorMessage: "Analysis failed: timeout" } }), { status: 200, headers: { "content-type": "application/json" } })
    );

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("CE_FAILED");
    expect(result.ceTaskId).toBe("ABC123");
    expect(result.analysisId).toBeNull();
    expect(result.reasons[0]).toContain("Analysis failed: timeout");
    expect(calls).toHaveLength(1);
    const ceUrl = new URL(calls[0]!.url);
    expect(ceUrl.pathname).toBe("/api/ce/task");
  });

  it("falls back to branch-based polling when report-task.txt is missing", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    expect(result.ceTaskId).toBeNull();
    expect(result.analysisId).toBeNull();
    expect(calls).toHaveLength(1);
    const qgUrl = new URL(calls[0]!.url);
    expect(qgUrl.searchParams.get("projectKey")).toBe("test-org_request");
    expect(qgUrl.searchParams.get("branch")).toBe("lazarus/job-J01");
    expect(qgUrl.searchParams.has("analysisId")).toBe(false);
  });
});

// -- Additional mergeJob branches --------------------------------------------

describe("mergeJob additional branches", () => {
  it("fails when merge-base check returns error code other than 0 or 1", async () => {
    const git = fakeGit({ ancestorExitCode: 128 });

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
    });

    expect(result.status).toBe("failed");
    expect(result.reasons[0]).toContain("could not check whether");
    expect(git.calls.some((call) => call.args[0] === "merge")).toBe(false);
  });

  it("handles merge conflict and aborts", async () => {
    const git = fakeGit({
      mergeExitCode: 1,
      mergeStderr: "CONFLICT (content): Merge conflict in index.js\n",
    });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
      logger,
      checkpoints,
    });

    expect(result.status).toBe("failed");
    expect(result.passed).toBe(false);
    expect(result.merged).toBe(false);
    expect(result.pushed).toBe(false);
    expect(result.reasons[0]).toContain("CONFLICT");
    expect(git.calls.map((call) => call.args.join(" "))).toContain("merge --abort");
    expect(git.calls.some((call) => call.args[0] === "push")).toBe(false);
  });

  it("fails when push fails but merge succeeds", async () => {
    const git = fakeGit({ pushExitCode: 1 });
    const logger = openLogger();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, PUSH_PATIENT: "true" },
      gitRunner: git.runner,
      logger,
    });

    expect(result.status).toBe("merged");
    expect(result.passed).toBe(true);
    expect(result.merged).toBe(true);
    expect(result.pushed).toBe(false);
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(result.reasons[0]).toContain("git push origin main exited with code 1");
  });

  it("skips merge when already merged but still pushes", async () => {
    const git = fakeGit({ ancestorExitCode: 0 });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, PUSH_PATIENT: "true" },
      gitRunner: git.runner,
      logger,
      checkpoints,
    });

    expect(result.status).toBe("already_merged");
    expect(result.passed).toBe(true);
    expect(result.merged).toBe(false);
    expect(result.alreadyMerged).toBe(true);
    expect(git.calls.some((call) => call.args[0] === "merge" && call.args[1] === "--no-ff")).toBe(false);
    expect(git.calls.some((call) => call.args.join(" ") === "push origin main")).toBe(true);
  });

  it("resumes from checkpoint when already merged", async () => {
    const checkpoints = await openCheckpoints();
    const cached = { ...PASSING_GATE, jobId: SAMPLE_JOB.id, branch: SAMPLE_JOB.branch, status: "already_merged" as const, passed: true, merged: false, alreadyMerged: true, pushed: false, reasons: [] };
    await checkpoints.markStep(MERGE_AGENT, SAMPLE_JOB.id, "done", COMMIT_SHA, cached);
    const git = fakeGit();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
      checkpoints,
    });

    expect(result).toEqual(cached);
    expect(git.calls).toHaveLength(0);
  });

  it("handles resume from failed merge checkpoint", async () => {
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep(MERGE_AGENT, SAMPLE_JOB.id, "failed", COMMIT_SHA, { status: "failed", passed: false });
    const git = fakeGit();
    const logger = openLogger();

    const result = await mergeJob({
      job: SAMPLE_JOB,
      verification: PASSING_VERIFICATION,
      gate: PASSING_GATE,
      commitSha: COMMIT_SHA,
      targetBranch: "main",
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      gitRunner: git.runner,
      logger,
      checkpoints,
    });

    // Should run merge again, not resume from failed
    expect(result.status).toBe("merged");
    expect(git.calls.length).toBeGreaterThan(0);
  });
});

// -- runGate main mode and restore scan ----------------------------------------

describe("runGate main mode", () => {
  it("branch mode (default) includes sonar.branch.name and no projectVersion", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(result.mode).toBe("branch");
    expect(result.passed).toBe(true);
    const scannerCall = scanner.calls[0]!;
    expect(scannerCall.args).toContain("-Dsonar.branch.name=lazarus/job-J01");
    expect(scannerCall.args.some((a) => a.startsWith("-Dsonar.projectVersion="))).toBe(false);
  });

  it("main mode includes sonar.branch.name=TARGET_BRANCH and projectVersion", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(result.mode).toBe("main");
    expect(result.passed).toBe(true);
    const scannerCall = scanner.calls[0]!;
    expect(scannerCall.args).toContain("-Dsonar.branch.name=main");
    expect(scannerCall.args).toContain("-Dsonar.projectVersion=run-J01-a1");
  });

  it("main mode with TARGET_BRANCH unset defaults to main", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      // TARGET_BRANCH not set
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(result.mode).toBe("main");
    expect(result.passed).toBe(true);
    const scannerCall = scanner.calls[0]!;
    expect(scannerCall.args).toContain("-Dsonar.branch.name=main");
    expect(scannerCall.args).toContain("-Dsonar.projectVersion=run-J01-a1");
  });

  it("main mode with custom runId and attempt builds correct projectVersion", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runId: "custom-run",
      attempt: 2,
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(result.mode).toBe("main");
    const scannerCall = scanner.calls[0]!;
    expect(scannerCall.args).toContain("-Dsonar.projectVersion=custom-run-J01-a2");
  });

  it("main mode, gate OK: no restore scan, no gate.restored event", async () => {
    await writeWorktree();
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));
    const logger = openLogger();

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints: await openCheckpoints(),
    });

    expect(result.passed).toBe(true);
    expect(result.mode).toBe("main");
    // Only one scanner call (no restore scan)
    expect(scanner.calls).toHaveLength(1);
    await logger.flush();
    const events = await readEvents(logger);
    const restoredEvents = events.filter((e) => e.event === "gate.restored");
    expect(restoredEvents).toHaveLength(0);
  });

  it("main mode, gate ERROR: runs restore scan on targetPath with restore projectVersion", async () => {
    await writeWorktree();
    const targetPath = path.join(workspaceDir(), "target");
    await fs.mkdir(path.join(targetPath, ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(targetPath, ".scannerwork", "report-task.txt"), "ceTaskId=RESTORE123\n", "utf8");

    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl, calls } = fakeFetch(
      // Initial quality gate poll (branch-based, no report-task.txt in worktree)
      () => gateResponse("ERROR", [{ status: "ERROR", metricKey: "new_coverage", error: "Coverage low" }]),
      // CE task poll for restore scan - PENDING
      () => new Response(JSON.stringify({ task: { status: "PENDING" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // CE task poll for restore scan - SUCCESS
      () => new Response(JSON.stringify({ task: { status: "SUCCESS", analysisId: "ANALYSIS_RESTORE" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // Quality gate poll for restore scan
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const logger = openLogger();
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints: await openCheckpoints(),
      sleep: async (ms) => { sleeps.push(ms); },
    });

    // Original gate result stays failed
    expect(result.passed).toBe(false);
    expect(result.status).toBe("ERROR");
    expect(result.mode).toBe("main");

    // Two scanner calls: initial + restore
    expect(scanner.calls).toHaveLength(2);
    const restoreCall = scanner.calls[1]!;
    expect(restoreCall.cwd).toBe(targetPath);
    expect(restoreCall.args).toContain("-Dsonar.projectVersion=run-J01-restore");
    expect(restoreCall.args).toContain("-Dsonar.branch.name=main");

    // gate.restored logged with ok true
    await logger.flush();
    const events = await readEvents(logger);
    const restoredEvents = events.filter((e) => e.event === "gate.restored");
    expect(restoredEvents).toHaveLength(1);
    expect(restoredEvents[0]!.detail).toMatchObject({ ok: true, reason: "" });
  });

  it("main mode, restore scan also gets sonar.sources and sonar.tests from env", async () => {
    await writeWorktree();
    const targetPath = path.join(workspaceDir(), "target");
    await fs.mkdir(path.join(targetPath, ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(targetPath, ".scannerwork", "report-task.txt"), "ceTaskId=RESTORE123\n", "utf8");

    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL, you can browse https://sonarcloud.io/dashboard?id=test-org_request\n",
    });
    const { fetchImpl } = fakeFetch(
      // Initial quality gate poll
      () => gateResponse("ERROR", [{ status: "ERROR", metricKey: "new_coverage", error: "Coverage low" }]),
      // CE task poll for restore scan - PENDING
      () => new Response(JSON.stringify({ task: { status: "PENDING" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // CE task poll for restore scan - SUCCESS
      () => new Response(JSON.stringify({ task: { status: "SUCCESS", analysisId: "ANALYSIS_RESTORE" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // Quality gate poll for restore scan
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const logger = openLogger();
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main", LAZARUS_SONAR_SOURCES: "src,lib", LAZARUS_SONAR_TESTS: "test" },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints: await openCheckpoints(),
      sleep: async (ms) => { sleeps.push(ms); },
    });

    // Two scanner calls: initial + restore
    expect(scanner.calls).toHaveLength(2);
    const initialCall = scanner.calls[0]!;
    const restoreCall = scanner.calls[1]!;
    // Both calls should have sources and tests args
    expect(initialCall.args).toContain("-Dsonar.sources=src,lib");
    expect(initialCall.args).toContain("-Dsonar.tests=test");
    expect(restoreCall.args).toContain("-Dsonar.sources=src,lib");
    expect(restoreCall.args).toContain("-Dsonar.tests=test");
  });

  it("main mode, restore scanner exits non-zero: gate.restored ok false, job result unchanged", async () => {
    await writeWorktree();
    const targetPath = path.join(workspaceDir(), "target");
    await fs.mkdir(path.join(targetPath, ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(targetPath, ".scannerwork", "report-task.txt"), "ceTaskId=RESTORE123\n", "utf8");

    // Track all scanner calls manually since we wrap the runner
    const allCalls: ScannerCall[] = [];
    const scanner = fakeScanner();
    const originalRunner = scanner.runner;
    const wrappedRunner: ScannerCommandRunner = async (file, args, options) => {
      allCalls.push({ file, args: [...args], cwd: options.cwd, env: { ...options.env }, inheritEnv: options.inheritEnv, shell: options.shell });
      if (allCalls.length === 2) {
        return { exitCode: 1, stdout: "", stderr: "scanner failed" };
      }
      return originalRunner(file, args, options);
    };
    const { fetchImpl } = fakeFetch(
      // Initial quality gate poll (branch-based)
      () => gateResponse("ERROR", [{ status: "ERROR", metricKey: "new_coverage", error: "Coverage low" }]),
      // CE task poll for restore scan - PENDING
      () => new Response(JSON.stringify({ task: { status: "PENDING" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // CE task poll for restore scan - SUCCESS
      () => new Response(JSON.stringify({ task: { status: "SUCCESS", analysisId: "ANALYSIS_RESTORE" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // Quality gate poll for restore scan - not reached because scanner fails
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const logger = openLogger();
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: wrappedRunner,
      fetchImpl,
      logger,
      checkpoints: await openCheckpoints(),
      sleep: async (ms) => { sleeps.push(ms); },
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("ERROR");

    // Two scanner calls: initial + restore (restore fails)
    expect(allCalls).toHaveLength(2);
    const restoreCall = allCalls[1]!;
    expect(restoreCall.cwd).toBe(targetPath);

    // gate.restored logged with ok false - reason comes from restoreResult.reasons
    await logger.flush();
    const events = await readEvents(logger);
    const restoredEvents = events.filter((e) => e.event === "gate.restored");
    expect(restoredEvents).toHaveLength(1);
    expect(restoredEvents[0]!.detail).toMatchObject({ ok: false, reason: expect.stringContaining("sonar-scanner exited with code 1") });
  });

  it("main mode, restore scanner throws: gate.restored ok false, job result unchanged", async () => {
    await writeWorktree();
    const targetPath = path.join(workspaceDir(), "target");
    await fs.mkdir(path.join(targetPath, ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(targetPath, ".scannerwork", "report-task.txt"), "ceTaskId=RESTORE123\n", "utf8");

    // Track all scanner calls manually since we wrap the runner
    const allCalls: ScannerCall[] = [];
    const scanner = fakeScanner();
    const originalRunner = scanner.runner;
    const throwingRunner: ScannerCommandRunner = async (file, args, options) => {
      allCalls.push({ file, args: [...args], cwd: options.cwd, env: { ...options.env }, inheritEnv: options.inheritEnv, shell: options.shell });
      if (allCalls.length === 2) throw new Error("ENOENT: scanner not found");
      return originalRunner(file, args, options);
    };
    const { fetchImpl } = fakeFetch(
      // Initial quality gate poll (branch-based)
      () => gateResponse("ERROR", [{ status: "ERROR", metricKey: "new_coverage", error: "Coverage low" }]),
      // CE task poll for restore scan - PENDING
      () => new Response(JSON.stringify({ task: { status: "PENDING" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // CE task poll for restore scan - SUCCESS
      () => new Response(JSON.stringify({ task: { status: "SUCCESS", analysisId: "ANALYSIS_RESTORE" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // Quality gate poll for restore scan - not reached because scanner throws
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const logger = openLogger();
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: throwingRunner,
      fetchImpl,
      logger,
      checkpoints: await openCheckpoints(),
      sleep: async (ms) => { sleeps.push(ms); },
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("ERROR");

    // Two scanner calls: initial + restore (restore throws)
    expect(allCalls).toHaveLength(2);
    const restoreCall = allCalls[1]!;
    expect(restoreCall.cwd).toBe(targetPath);

    // gate.restored logged with ok false - reason comes from restoreResult.reasons
    await logger.flush();
    const events = await readEvents(logger);
    const restoredEvents = events.filter((e) => e.event === "gate.restored");
    expect(restoredEvents).toHaveLength(1);
    expect(restoredEvents[0]!.detail).toMatchObject({ ok: false, reason: expect.stringContaining("sonar-scanner exited with code null") });
  });

  it("main mode without report-task.txt: project_status queried with projectKey and no branch", async () => {
    await writeWorktree();
    // No .scannerwork/report-task.txt
    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL\n",
    });
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: scanner.runner,
      fetchImpl,
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
    });

    expect(result.passed).toBe(true);
    expect(result.mode).toBe("main");
    expect(result.ceTaskId).toBeNull();
    expect(result.analysisId).toBeNull();

    // Quality gate API called with projectKey only, no branch, no analysisId
    expect(calls).toHaveLength(1);
    const qgUrl = new URL(calls[0]!.url);
    expect(qgUrl.searchParams.get("projectKey")).toBe("test-org_request");
    expect(qgUrl.searchParams.has("branch")).toBe(false);
    expect(qgUrl.searchParams.has("analysisId")).toBe(false);
  });

  it("main mode, restore scan polls quality gate by analysisId from report-task.txt", async () => {
    await writeWorktree();
    const targetPath = path.join(workspaceDir(), "target");
    await fs.mkdir(path.join(targetPath, ".scannerwork"), { recursive: true });
    await fs.writeFile(path.join(targetPath, ".scannerwork", "report-task.txt"), "ceTaskId=RESTORE123\n", "utf8");

    const scanner = fakeScanner({
      stdout: "ANALYSIS SUCCESSFUL\n",
    });
    const { fetchImpl, calls } = fakeFetch(
      // Initial quality gate poll (branch-based, no report-task.txt in worktree)
      () => gateResponse("ERROR", [{ status: "ERROR", metricKey: "new_coverage", error: "Coverage low" }]),
      // CE task poll for restore scan - PENDING
      () => new Response(JSON.stringify({ task: { status: "PENDING" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // CE task poll for restore scan - SUCCESS with analysisId
      () => new Response(JSON.stringify({ task: { status: "SUCCESS", analysisId: "ANALYSIS_RESTORE" } }), { status: 200, headers: { "content-type": "application/json" } }),
      // Quality gate poll for restore scan - should use analysisId
      () => gateResponse("OK", OK_CONDITIONS)
    );
    const logger = openLogger();
    const sleeps: number[] = [];

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints: await openCheckpoints(),
      sleep: async (ms) => { sleeps.push(ms); },
    });

    // Original gate result stays failed
    expect(result.passed).toBe(false);
    expect(result.status).toBe("ERROR");

    // Quality gate API should be called twice: initial (branch-based) and restore (analysisId)
    const qgCalls = calls.filter((c) => c.url.includes("/api/qualitygates/project_status"));
    expect(qgCalls).toHaveLength(2);

    // First call: main mode initial gate uses projectKey only (no branch)
    const firstQgUrl = new URL(qgCalls[0]!.url);
    expect(firstQgUrl.searchParams.get("projectKey")).toBe("test-org_request");
    expect(firstQgUrl.searchParams.has("branch")).toBe(false);
    expect(firstQgUrl.searchParams.has("analysisId")).toBe(false);

    // Second call: restore scan should use analysisId
    const restoreQgUrl = new URL(qgCalls[1]!.url);
    expect(restoreQgUrl.searchParams.get("analysisId")).toBe("ANALYSIS_RESTORE");
    expect(restoreQgUrl.searchParams.has("projectKey")).toBe(false);
    expect(restoreQgUrl.searchParams.has("branch")).toBe(false);
  });
});

// -- runGate SonarQube issues check (per-file sonarIssues jobs) ---------------

describe("runGate sonarIssues check", () => {
  const SONAR_ISSUES_JOB: Job = {
    id: "J02",
    concern: "smells",
    title: "Fix 2 SonarQube code smells in src/foo.ts",
    doneCondition: "SonarQube reports none of these issues in src/foo.ts",
    branch: "lazarus/job-J02",
    tirionPrompt: "prompt",
    sonarIssues: [
      { file: "src/foo.ts", rule: "typescript:S1234", line: 10 },
      { file: "src/foo.ts", rule: "typescript:S5678", line: null },
      { file: "src/bar.ts", rule: "javascript:S111", line: 3 },
    ],
  };

  function issuesResponse(issues: unknown[]): Response {
    return new Response(JSON.stringify({ issues }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  function issueSearchCalls(calls: Array<{ url: string; init?: RequestInit }>): URL[] {
    return calls
      .map((call) => new URL(call.url))
      .filter((url) => url.pathname === "/api/issues/search");
  }

  it("passes when the issues search returns none of the job's rules", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => gateResponse("OK", OK_CONDITIONS),
      () => issuesResponse([{ rule: "some-other-rule", line: 99 }]),
    );

    const result = await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    expect(result.status).toBe("OK");
    // One issues search per file in the job, after the quality gate poll.
    const issueUrls = issueSearchCalls(calls);
    expect(issueUrls).toHaveLength(2);
    expect(issueUrls[0]!.searchParams.get("componentKeys")).toBe("test-org_request:src/foo.ts");
    expect(issueUrls[1]!.searchParams.get("componentKeys")).toBe("test-org_request:src/bar.ts");
    for (const url of issueUrls) {
      expect(url.searchParams.get("resolved")).toBe("false");
      expect(url.searchParams.get("ps")).toBe("100");
    }
  });

  it("fails with 'SonarQube still reports <rule> in <file>' when an issue remains", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(
      () => gateResponse("OK", OK_CONDITIONS),
      () => issuesResponse([{ rule: "typescript:S1234", line: 10 }]),
    );
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const result = await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger,
      checkpoints,
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("SONAR_ISSUES_REMAIN");
    expect(result.reasons).toContain("SonarQube still reports typescript:S1234 in src/foo.ts");
    await logger.flush();
    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual(["gate.result", "gate.result", "job.rejected"]);
    const records = await checkpoints.load();
    expect(records[0]).toMatchObject({ jobId: GATE_AGENT, step: SONAR_ISSUES_JOB.id, status: "failed" });
  });

  it("fails the gate when the issues search answers with an HTTP error", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(
      () => gateResponse("OK", OK_CONDITIONS),
      () => new Response("upstream boom", { status: 500 }),
    );

    const result = await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(false);
    expect(result.status).toBe("SONAR_ISSUES_REMAIN");
    expect(result.reasons[0]).toContain("SonarQube issues search failed for src/foo.ts with HTTP 500: upstream boom");
  });

  it("fails the gate when the issues search call throws", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/issues/search")) {
        throw new Error("network down");
      }
      return gateResponse("OK", OK_CONDITIONS);
    });

    const result = await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(false);
    expect(result.reasons[0]).toContain("SonarQube issues search failed for src/foo.ts: network down");
  });

  it("sends the job branch on the issues search in branch mode", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => gateResponse("OK", OK_CONDITIONS),
      () => issuesResponse([]),
    );

    const result = await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    const [firstIssueUrl] = issueSearchCalls(calls);
    expect(firstIssueUrl!.searchParams.get("branch")).toBe("lazarus/job-J02");
  });

  it("sends no branch parameter on the issues search in main mode", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(
      () => gateResponse("OK", OK_CONDITIONS),
      () => issuesResponse([]),
    );

    const result = await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    const issueUrls = issueSearchCalls(calls);
    expect(issueUrls.length).toBeGreaterThan(0);
    for (const url of issueUrls) {
      expect(url.searchParams.has("branch")).toBe(false);
    }
  });

  it("never puts the token in a logged event", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl } = fakeFetch(
      () => gateResponse("OK", OK_CONDITIONS),
      () => issuesResponse([{ rule: "typescript:S1234", line: 10 }]),
    );
    const logger = openLogger();

    await runGate({
      job: SONAR_ISSUES_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
      logger,
    });

    await logger.flush();
    const events = await readEvents(logger);
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(JSON.stringify(event)).not.toContain("test-token");
    }
  });

  it("makes no issues call for a job without sonarIssues", async () => {
    await writeWorktree();
    const scanner = fakeScanner();
    const { fetchImpl, calls } = fakeFetch(() => gateResponse("OK", OK_CONDITIONS));

    const result = await runGate({
      job: SAMPLE_JOB,
      workspaceDir: workspaceDir(),
      env: { ...NIGHT_ENV },
      runner: scanner.runner,
      fetchImpl,
    });

    expect(result.passed).toBe(true);
    expect(issueSearchCalls(calls)).toHaveLength(0);
  });
});

// -- runGate ERROR gate reasons (the gate says why) ---------------------------

describe("runGate ERROR gate reasons", () => {
	const RELIABILITY_ERROR_CONDITIONS = [
		{
			status: "ERROR",
			metricKey: "new_reliability_rating",
			metricName: "Reliability on New Code",
			comparator: "GT",
			actualValue: "4",
			errorThreshold: "1",
		},
	];

	function newIssuesResponse(issues: unknown[], total?: number): Response {
		return new Response(JSON.stringify(total === undefined ? { issues } : { issues, total }), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	}

	interface ChangedFilesGitOptions {
		mergeBaseExitCode?: number;
		mergeBaseStdout?: string;
		diffExitCode?: number;
		diffStdout?: string;
		throws?: boolean;
	}

	function fakeChangedFilesGit(options: ChangedFilesGitOptions = {}) {
		const calls: Array<{ args: string[]; cwd: string }> = [];
		const runner: GitRunner = async (args, cwd) => {
			calls.push({ args: [...args], cwd });
			if (options.throws) {
				throw new Error("git failed to start");
			}
			if (args[0] === "merge-base") {
				return { exitCode: options.mergeBaseExitCode ?? 0, stdout: options.mergeBaseStdout ?? "base123\n", stderr: "" };
			}
			return { exitCode: options.diffExitCode ?? 0, stdout: options.diffStdout ?? "", stderr: "" };
		};
		return { runner, calls };
	}

	it("names the failing condition and lists the new issues on an ERROR gate", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl, calls } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() =>
				newIssuesResponse([
					{
						rule: "javascript:S1234",
						severity: "MAJOR",
						component: "test-org_request:lib/pool.js",
						line: 12,
						message: "Extract this function",
					},
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
			baseUrl: "https://sonar.example.com",
		});

		expect(result.passed).toBe(false);
		expect(result.status).toBe("ERROR");
		expect(result.reasons).toEqual([
			"SonarQube gate: new_reliability_rating is 4, must be at most 1",
			"javascript:S1234 in lib/pool.js line 12: Extract this function",
		]);

		const issueCall = calls.find((call) => call.url.includes("/api/issues/search"));
		const issueUrl = new URL(issueCall!.url);
		expect(issueUrl.origin).toBe("https://sonar.example.com");
		expect(issueUrl.searchParams.get("componentKeys")).toBe("test-org_request");
		expect(issueUrl.searchParams.get("resolved")).toBe("false");
		expect(issueUrl.searchParams.get("inNewCodePeriod")).toBe("true");
		expect(issueUrl.searchParams.get("ps")).toBe("50");
		expect(issueUrl.searchParams.get("branch")).toBe("lazarus/job-J01");
		expect(issueCall!.init?.method).toBe("GET");
		expect(new Headers(issueCall!.init?.headers).get("Authorization")).toBe("Bearer test-token");

		// The changed files are read from the job worktree against the target branch.
		expect(git.calls).toEqual([
			{ args: ["merge-base", "HEAD", "main"], cwd: worktreePath() },
			{ args: ["diff", "--name-only", "base123", "HEAD"], cwd: worktreePath() },
		]);
	});

	it("orders issues worst severity first and the job's changed files before others", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit({ diffStdout: "lib/pool.js\nsrc/app.js\n" });
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() =>
				newIssuesResponse([
					{ rule: "ts:A", severity: "MAJOR", component: "test-org_request:src/other.js", line: 1, message: "m1" },
					{ rule: "ts:B", severity: "BLOCKER", component: "test-org_request:lib/pool.js", line: 2, message: "m2" },
					{ rule: "ts:C", severity: "MAJOR", component: "test-org_request:lib/pool.js", line: 3, message: "m3" },
					{ rule: "ts:D", severity: "MINOR", component: "test-org_request:src/other.js", line: 4, message: "m4" },
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons).toEqual([
			"SonarQube gate: new_reliability_rating is 4, must be at most 1",
			"ts:B in lib/pool.js line 2: m2",
			"ts:C in lib/pool.js line 3: m3",
			"ts:A in src/other.js line 1: m1",
			"ts:D in src/other.js line 4: m4",
		]);
	});

	it("reads the changed files against the configured target branch", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() => newIssuesResponse([{ rule: "ts:A", severity: "MINOR", component: "test-org_request:lib/pool.js", line: 1, message: "m" }]),
		);

		await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV, TARGET_BRANCH: "master" },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(git.calls[0]!.args).toEqual(["merge-base", "HEAD", "master"]);
	});

	it("counts the issues it does not list", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const issues = Array.from({ length: 12 }, (_, index) => ({
			rule: `ts:R${index}`,
			severity: "MINOR",
			component: "test-org_request:lib/pool.js",
			line: index + 1,
			message: `m${index}`,
		}));
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() => newIssuesResponse(issues, 17),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons).toHaveLength(12);
		expect(result.reasons[10]).toBe("ts:R9 in lib/pool.js line 10: m9");
		expect(result.reasons[11]).toBe("and 7 more");
	});

	it("lists no 'more' line when the ten listed issues are all of them", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const issues = Array.from({ length: 10 }, (_, index) => ({
			rule: `ts:R${index}`,
			severity: "MINOR",
			component: "test-org_request:lib/pool.js",
			line: index + 1,
			message: `m${index}`,
		}));
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() => newIssuesResponse(issues, 10),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons).toHaveLength(11);
		expect(result.reasons[10]).toBe("ts:R9 in lib/pool.js line 10: m9");
		expect(result.reasons.some((reason) => reason.includes(" more"))).toBe(false);
	});

	it("cuts an issue message to 200 characters", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() =>
				newIssuesResponse([
					{
						rule: "javascript:S1234",
						severity: "MAJOR",
						component: "test-org_request:lib/pool.js",
						line: 12,
						message: "x".repeat(250),
					},
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons[1]).toBe(`javascript:S1234 in lib/pool.js line 12: ${"x".repeat(200)}`);
	});

	it("keeps the condition lines when the issues search answers with an HTTP error", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() => new Response("upstream boom", { status: 500 }),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
		});

		expect(result.reasons).toEqual(["SonarQube gate: new_reliability_rating is 4, must be at most 1"]);
	});

	it("keeps the condition lines when the issues search call throws", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() => {
				throw new Error("network down");
			},
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
		});

		expect(result.reasons).toEqual(["SonarQube gate: new_reliability_rating is 4, must be at most 1"]);
	});

	it("keeps the condition lines when the issues search returns no issues", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() => newIssuesResponse([]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
		});

		expect(result.reasons).toEqual(["SonarQube gate: new_reliability_rating is 4, must be at most 1"]);
	});

	it("keeps today's text when an ERROR gate has no failing conditions, even with issues", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", []),
			() =>
				newIssuesResponse([
					{ rule: "ts:A", severity: "MAJOR", component: "test-org_request:lib/pool.js", line: 1, message: "m" },
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
		});

		expect(result.reasons).toEqual(["SonarQube quality gate failed"]);
	});

	it("writes 'must be at least' for the LT comparator", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const { fetchImpl } = fakeFetch(
			() =>
				gateResponse("ERROR", [
					{
						status: "ERROR",
						metricKey: "new_security_hotspots_reviewed",
						comparator: "LT",
						actualValue: "50.0",
						errorThreshold: "80",
					},
				]),
			() => newIssuesResponse([]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
		});

		expect(result.reasons).toEqual([
			"SonarQube gate: new_security_hotspots_reviewed is 50.0, must be at least 80",
		]);
	});

	it("falls back to the condition's own error text, before the issue lines", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() =>
				gateResponse("ERROR", [
					{ status: "ERROR", metricKey: "new_bugs", error: "New bugs > 0" },
				]),
			() =>
				newIssuesResponse([
					{ rule: "ts:A", severity: "MINOR", component: "test-org_request:lib/pool.js", line: 1, message: "m" },
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons).toEqual([
			"New bugs > 0",
			"ts:A in lib/pool.js line 1: m",
		]);
	});

	it("uses the generic gate-failed line for a failing condition without data", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", [{ status: "ERROR", metricKey: "new_bugs" }]),
			() =>
				newIssuesResponse([
					{ rule: "ts:A", severity: "MINOR", component: "test-org_request:lib/pool.js", line: 1, message: "m" },
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons).toEqual([
			"SonarQube quality gate failed",
			"ts:A in lib/pool.js line 1: m",
		]);
	});

	it("sorts unknown severities last", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() =>
				newIssuesResponse([
					{ rule: "ts:B", severity: "WEIRD", component: "test-org_request:b.js", line: 2, message: "mb" },
					{ rule: "ts:C", component: "test-org_request:c.js", line: 3, message: "mc" },
					{ rule: "ts:A", severity: "INFO", component: "test-org_request:a.js", line: 1, message: "ma" },
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons.slice(1)).toEqual([
			"ts:A in a.js line 1: ma",
			"ts:B in b.js line 2: mb",
			"ts:C in c.js line 3: mc",
		]);
	});

	it("formats an issue without component, line, message or rule", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() =>
				newIssuesResponse([
					{ rule: "ts:NoMeta", severity: "INFO" },
					{ rule: "ts:EmptyComponent", severity: "INFO", component: "", line: 5, message: "me" },
					{ rule: "ts:BareComponent", severity: "INFO", component: "lib/standalone.js", line: 6, message: "mb" },
					{ severity: "MINOR", component: "test-org_request:lib/pool.js", line: 7, message: "no rule here" },
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		// The issue without a rule is skipped; the others keep what they have.
		// The skipped issue still counts in "and N more" (4 issues, 3 listed).
		expect(result.reasons.slice(1)).toEqual([
			"ts:NoMeta: ",
			"ts:EmptyComponent line 5: me",
			"ts:BareComponent in lib/standalone.js line 6: mb",
			"and 1 more",
		]);
	});

	it("never puts the token in an ERROR gate reason", async () => {
		await writeWorktree();
		const scanner = fakeScanner();
		const git = fakeChangedFilesGit();
		const { fetchImpl } = fakeFetch(
			() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
			() =>
				newIssuesResponse([
					{
						rule: "ts:A",
						severity: "MINOR",
						component: "test-org_request:lib/pool.js",
						line: 1,
						message: "leaked test-token in the message",
					},
				]),
		);

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV },
			runner: scanner.runner,
			fetchImpl,
			gitRunner: git.runner,
		});

		expect(result.reasons[1]).toBe("ts:A in lib/pool.js line 1: leaked *** in the message");
		for (const reason of result.reasons) {
			expect(reason).not.toContain("test-token");
		}
	});

	it("keeps the issue order when the changed-files read fails", async () => {
		const issues = [
			{ rule: "ts:A", severity: "MAJOR", component: "test-org_request:src/other.js", line: 1, message: "m1" },
			{ rule: "ts:B", severity: "MAJOR", component: "test-org_request:lib/pool.js", line: 2, message: "m2" },
		];
		const gitOptions: ChangedFilesGitOptions[] = [
			{ mergeBaseExitCode: 1 },
			{ mergeBaseExitCode: 0, mergeBaseStdout: "" },
			{ diffExitCode: 128 },
			{ throws: true },
		];
		for (const gitOptionsItem of gitOptions) {
			await writeWorktree();
			const scanner = fakeScanner();
			const git = fakeChangedFilesGit(gitOptionsItem);
			const { fetchImpl } = fakeFetch(
				() => gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS),
				() => newIssuesResponse(issues),
			);

			const result = await runGate({
				job: SAMPLE_JOB,
				workspaceDir: workspaceDir(),
				env: { ...NIGHT_ENV },
				runner: scanner.runner,
				fetchImpl,
				gitRunner: git.runner,
			});

			// The issues still lead the order the search returned them in.
			expect(result.reasons).toEqual([
				"SonarQube gate: new_reliability_rating is 4, must be at most 1",
				"ts:A in src/other.js line 1: m1",
				"ts:B in lib/pool.js line 2: m2",
			]);
		}
	});

	it("sends no branch parameter in main mode and reads the issues before the restore scan", async () => {
		await writeWorktree();
		const git = fakeChangedFilesGit();
		const sequence: string[] = [];
		const issueUrls: URL[] = [];
		const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
			const url =
				typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
			const pathname = new URL(url).pathname;
			sequence.push(`fetch:${pathname}`);
			if (pathname === "/api/issues/search") {
				issueUrls.push(new URL(url));
				return newIssuesResponse([
					{
						rule: "javascript:S1234",
						severity: "MAJOR",
						component: "test-org_request:lib/pool.js",
						line: 12,
						message: "Extract this function",
					},
				]);
			}
			return gateResponse("ERROR", RELIABILITY_ERROR_CONDITIONS);
		});
		let scannerCalls = 0;
		const runner: ScannerCommandRunner = async () => {
			scannerCalls += 1;
			sequence.push("scanner");
			// The restore scan's scanner fails, so the restore stops there.
			return scannerCalls === 1
				? { exitCode: 0, stdout: "", stderr: "" }
				: { exitCode: 1, stdout: "", stderr: "restore scanner failed" };
		};
		const logger = openLogger();

		const result = await runGate({
			job: SAMPLE_JOB,
			workspaceDir: workspaceDir(),
			env: { ...NIGHT_ENV, LAZARUS_SONAR_GATE_MODE: "main" },
			runner,
			fetchImpl,
			gitRunner: git.runner,
			logger,
			checkpoints: await openCheckpoints(),
		});

		expect(result.mode).toBe("main");
		expect(result.status).toBe("ERROR");
		expect(result.reasons).toEqual([
			"SonarQube gate: new_reliability_rating is 4, must be at most 1",
			"javascript:S1234 in lib/pool.js line 12: Extract this function",
		]);
		expect(issueUrls).toHaveLength(1);
		expect(issueUrls[0]!.searchParams.has("branch")).toBe(false);
		// The issues are read after the gate poll, before the result is
		// logged and before the restore scan (the second scanner call)
		// replaces the analysis.
		expect(sequence).toEqual([
			"scanner",
			"fetch:/api/qualitygates/project_status",
			"fetch:/api/issues/search",
			"scanner",
		]);

		await logger.flush();
		const events = await readEvents(logger);
		const gateResultEvent = events.find((event) => event.event === "gate.result");
		expect((gateResultEvent!.detail as { reasons: string[] }).reasons).toEqual(result.reasons);
	});
});

// -- buildSonarScannerArgs projectVersion -------------------------------------

describe("buildSonarScannerArgs projectVersion", () => {
  it("includes both projectVersion and branch when both are set", () => {
    const args = buildSonarScannerArgs({
      projectKey: "test-org_request",
      organization: "test-org",
      branch: "main",
      projectVersion: "run-J01-a1",
    });
    expect(args).toContain("-Dsonar.projectVersion=run-J01-a1");
    expect(args).toContain("-Dsonar.branch.name=main");
  });

  it("includes branch and omits projectVersion when projectVersion is empty", () => {
    const args = buildSonarScannerArgs({
      projectKey: "test-org_request",
      organization: "test-org",
      branch: "lazarus/job-J01",
      projectVersion: "",
    });
    expect(args).toContain("-Dsonar.branch.name=lazarus/job-J01");
    expect(args.some((a) => a.startsWith("-Dsonar.projectVersion="))).toBe(false);
  });

  it("includes branch and omits projectVersion when projectVersion is undefined", () => {
    const args = buildSonarScannerArgs({
      projectKey: "test-org_request",
      organization: "test-org",
      branch: "lazarus/job-J01",
    });
    expect(args).toContain("-Dsonar.branch.name=lazarus/job-J01");
    expect(args.some((a) => a.startsWith("-Dsonar.projectVersion="))).toBe(false);
  });
});

// -- pollQualityGate ------------------------------------------------------------

describe("pollQualityGate", () => {
  const baseOptions: QualityGatePollOptions = {
    projectKey: "test-org_request",
    token: "test-token",
    fetchImpl: vi.fn(),
    baseUrl: "https://sonarcloud.io",
    pollIntervalMs: 100,
    timeoutMs: 1000,
    now: () => Date.now(),
    sleep: vi.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns ERROR_HTTP immediately on 4xx (not 429) with error message from JSON body", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ errors: [{ msg: "Project not found" }] }), {
        status: 404,
        headers: { "content-type": "application/json" },
      })
    );
    const result = await pollQualityGate({ ...baseOptions, fetchImpl });
    expect(result.status).toBe("ERROR_HTTP");
    expect(result.reasons[0]).toContain("HTTP 404");
    expect(result.reasons[0]).toContain("Project not found");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns ERROR_HTTP immediately on 4xx without error message when body has no errors", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({}), { status: 400, headers: { "content-type": "application/json" } })
    );
    const result = await pollQualityGate({ ...baseOptions, fetchImpl });
    expect(result.status).toBe("ERROR_HTTP");
    expect(result.reasons[0]).toContain("HTTP 400");
    expect(result.reasons[0]).not.toContain(":");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("returns ERROR_HTTP immediately on 4xx when body is not JSON", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response("Bad Request", { status: 400, headers: { "content-type": "text/plain" } })
    );
    const result = await pollQualityGate({ ...baseOptions, fetchImpl });
    expect(result.status).toBe("ERROR_HTTP");
    expect(result.reasons[0]).toContain("HTTP 400");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries on 429 and eventually times out with last error", async () => {
    let callCount = 0;
    const fetchImpl = vi.fn().mockImplementation(() => {
      callCount++;
      return new Response("Too Many Requests", { status: 429 });
    });
    const now = { value: Date.now() };
    const sleep = vi.fn().mockImplementation(async () => { now.value += 100; });
    const result = await pollQualityGate({ ...baseOptions, fetchImpl, now: () => now.value, sleep, timeoutMs: 500 });
    expect(result.status).toBe("TIMEOUT");
    // lastError is set to the HTTP status, not the response body
    expect(result.reasons[0]).toContain("HTTP 429");
    expect(callCount).toBeGreaterThan(1);
  });

  it("retries on 5xx and eventually times out with last error", async () => {
    let callCount = 0;
    const fetchImpl = vi.fn().mockImplementation(() => {
      callCount++;
      return new Response("Server Error", { status: 503 });
    });
    const now = { value: Date.now() };
    const sleep = vi.fn().mockImplementation(async () => { now.value += 100; });
    const result = await pollQualityGate({ ...baseOptions, fetchImpl, now: () => now.value, sleep, timeoutMs: 500 });
    expect(result.status).toBe("TIMEOUT");
    // lastError is set to the HTTP status, not the response body
    expect(result.reasons[0]).toContain("HTTP 503");
    expect(callCount).toBeGreaterThan(1);
  });

  it("returns SUCCESS when PENDING then OK", async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ projectStatus: { status: "PENDING", conditions: [] } }), { status: 200, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ projectStatus: { status: "OK", conditions: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const result = await pollQualityGate({ ...baseOptions, fetchImpl, sleep, pollIntervalMs: 10, timeoutMs: 5000 });
    expect(result.status).toBe("OK");
    expect(result.projectStatus).toBe("OK");
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it("returns FAILED when status is FAILED", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ projectStatus: { status: "FAILED", conditions: [] } }), { status: 200, headers: { "content-type": "application/json" } })
    );
    const result = await pollQualityGate({ ...baseOptions, fetchImpl });
    expect(result.status).toBe("FAILED");
    expect(result.projectStatus).toBe("FAILED");
  });

  it("returns CANCELED when status is CANCELED", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ projectStatus: { status: "CANCELED", conditions: [] } }), { status: 200, headers: { "content-type": "application/json" } })
    );
    const result = await pollQualityGate({ ...baseOptions, fetchImpl });
    expect(result.status).toBe("CANCELED");
    expect(result.projectStatus).toBe("CANCELED");
  });

  it("returns the unknown status as-is (not ERROR_HTTP)", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ projectStatus: { status: "WEIRD_STATUS", conditions: [] } }), { status: 200, headers: { "content-type": "application/json" } })
    );
    const result = await pollQualityGate({ ...baseOptions, fetchImpl });
    // The code returns the actual status string, not ERROR_HTTP
    expect(result.status).toBe("WEIRD_STATUS");
    expect(result.reasons[0]).toContain("SonarQube returned an invalid quality gate status");
  });

  it("retries when fetch throws", async () => {
    const fetchImpl = vi.fn()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(new Response(JSON.stringify({ projectStatus: { status: "OK", conditions: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const result = await pollQualityGate({ ...baseOptions, fetchImpl, sleep, pollIntervalMs: 10, timeoutMs: 5000 });
    expect(result.status).toBe("OK");
    expect(result.projectStatus).toBe("OK");
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });
});

// -- runScannerCommand ---------------------------------------------------------

describe("runScannerCommand", () => {
  const baseOptions: ScannerCommandOptions = {
    cwd: "/tmp",
    env: {},
    inheritEnv: false,
    shell: false,
  };

  it("resolves with exitCode null when executable is missing (ENOENT)", async () => {
    const result = await runScannerCommand("nonexistent-scanner-that-does-not-exist-12345", ["-X"], baseOptions);
    expect(result.exitCode).toBeNull();
    // stderr may be empty but exitCode should be null (not throwing)
  });

  it("resolves with non-zero exitCode when scanner fails", async () => {
    // Use a command that fails reliably
    const result = await runScannerCommand("sh", ["-c", "exit 42"], baseOptions);
    expect(result.exitCode).toBe(42);
  });

  it("resolves with exitCode 0 when command succeeds", async () => {
    const result = await runScannerCommand("sh", ["-c", "echo hello"], baseOptions);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("hello");
  });
});
