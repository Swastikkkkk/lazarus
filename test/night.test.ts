import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runNight, type NightOptions, type NightSteps } from "../src/night.js";
import type { Job, Plan } from "../src/agents/planner.js";
import type { PatientVitals } from "../src/agents/triage.js";
import type { GateResult, MergeResult } from "../src/agents/gate.js";
import type { VerificationResult } from "../src/agents/verifier.js";
import type { SurgeonResult } from "../src/agents/surgeon.js";
import { JsonlLogger } from "../src/log/jsonl-logger.js";
import { CheckpointStore } from "../src/state/checkpoint-store.js";
import { runCli } from "../src/cli.js";

let tmpDir: string;
let oldOmegaHome: string | undefined;
const NOW = "2026-12-19T21:04:11.532Z";
const fixedNow = () => new Date(NOW);
const env = { TARGET_REPO_URL: "https://example.test/patient.git", TARGET_BRANCH: "main" };

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-night-"));
  oldOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega");
  await fs.mkdir(path.join(tmpDir, "workspace", "target"), { recursive: true });
});

afterEach(async () => {
  if (oldOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = oldOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function jobs(count: number): Job[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `J${String(index + 1).padStart(2, "0")}`;
    return {
      id,
      concern: "build",
      title: `Fix ${id}`,
      doneCondition: "npm run build exits 0",
      branch: `lazarus/job-${id}`,
      tirionPrompt: `Prompt for ${id}`,
    };
  });
}

function vitals(): PatientVitals {
  return {
    patient: { repoUrl: env.TARGET_REPO_URL, branch: "main", repoPath: path.join(tmpDir, "workspace", "target") },
    install: { command: "npm ci", exitCode: 0, ok: true },
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, parsed: true },
    audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
    outdated: { count: 0, names: [] },
    sonar: { status: "missing_config", missing: [] },
    recordedAt: NOW,
  };
}

function plan(count: number): Plan {
  return { jobs: jobs(count), totalFindings: count, droppedCount: 0 };
}

function passingVerification(job: Job): VerificationResult {
  return {
    jobId: job.id,
    commitSha: `sha-${job.id}`,
    status: "passed",
    passed: true,
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, coverage: 100 },
    coverage: 100,
    doneCondition: { passed: true, reasons: [] },
    reasons: [],
  };
}

function passingGate(job: Job): GateResult {
  return { jobId: job.id, branch: job.branch, status: "OK", projectStatus: "OK", passed: true, conditions: [], failingConditions: [], analysisUrl: null, reasons: [] };
}

function passingMerge(job: Job): MergeResult {
  return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, status: "merged", passed: true, merged: true, alreadyMerged: false, pushed: false, reasons: [] };
}

function fakeSteps(jobPlan: Plan): NightSteps & {
  surgeon: ReturnType<typeof vi.fn>;
  verifier: ReturnType<typeof vi.fn>;
  gate: ReturnType<typeof vi.fn>;
  merge: ReturnType<typeof vi.fn>;
} {
  const surgeon = vi.fn(async ({ job }: { job: Job }): Promise<SurgeonResult> => ({
    jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1,
    answerPath: "answer", status: "committed",
  }));
  const verifier = vi.fn(async ({ job }: { job: Job }) => passingVerification(job));
  const gate = vi.fn(async ({ job }: { job: Job }) => passingGate(job));
  const merge = vi.fn(async ({ job }: { job: Job }) => passingMerge(job));
  return {
    triage: vi.fn(async () => vitals()),
    planner: vi.fn(async () => jobPlan),
    surgeon,
    verifier,
    gate,
    merge,
  };
}

async function execute(steps: Partial<NightSteps>, extra: Partial<NightOptions> = {}) {
  const runsDir = path.join(tmpDir, "runs");
  const logger = new JsonlLogger({ runsDir, now: fixedNow });
  const checkpoints = await CheckpointStore.open({
    statePath: path.join(runsDir, "state", "night.json"),
    runId: "night-test",
    now: fixedNow,
    onRecoveryIssue: () => {},
  });
  const result = await runNight({
    env,
    workspaceDir: path.join(tmpDir, "workspace"),
    runsDir,
    runId: "night-test",
    now: fixedNow,
    logger,
    checkpoints,
    gitRunner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    steps,
    ...extra,
  });
  return { result, logger, checkpoints };
}

async function events(logger: JsonlLogger): Promise<Array<{ event: string; job?: string; detail?: { message?: string; reason?: string } }>> {
  const text = await fs.readFile(logger.jsonlPath, "utf8");
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

describe("night runner", () => {
  it("runs and merges a full night of two jobs in order", async () => {
    const steps = fakeSteps(plan(2));
    const { result, logger } = await execute(steps);
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 2, jobsMerged: 2, jobsNeedsHuman: 0 });
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02"]);
    expect(steps.verifier).toHaveBeenCalledTimes(2);
    expect(steps.gate).toHaveBeenCalledTimes(2);
    expect(steps.merge).toHaveBeenCalledTimes(2);
    const logged = await events(logger);
    expect(logged[0]?.event).toBe("night.started");
    expect(logged.at(-1)?.event).toBe("night.finished");
    expect(logged.filter((event) => event.event === "job.started")).toHaveLength(2);
  });

  it("retries once with the failure reasons added to the Tirion prompt", async () => {
    const steps = fakeSteps(plan(1));
    let verificationAttempt = 0;
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => {
      verificationAttempt += 1;
      if (verificationAttempt === 1) {
        return { ...passingVerification(job), status: "failed" as const, passed: false, reasons: ["tests failed"] };
      }
      return passingVerification(job);
    });
    const { result } = await execute(steps);
    expect(result).toMatchObject({ jobsMerged: 1, jobsNeedsHuman: 0 });
    expect(steps.surgeon).toHaveBeenCalledTimes(2);
    expect(steps.surgeon.mock.calls[1][0].attempt).toBe(2);
    expect(steps.surgeon.mock.calls[1][0].job.tirionPrompt).toContain("tests failed");
    expect(steps.merge).toHaveBeenCalledTimes(1);
  });

  it("marks a job needs-human after two failures and exits the loop normally", async () => {
    const steps = fakeSteps(plan(2));
    steps.gate = vi.fn(async ({ job }: { job: Job }) => job.id === "J01"
      ? { ...passingGate(job), status: "ERROR", projectStatus: "ERROR", passed: false, reasons: ["coverage below 80"] }
      : passingGate(job));
    const { result, logger } = await execute(steps);
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 2, jobsMerged: 1, jobsNeedsHuman: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(3);
    expect(steps.merge).toHaveBeenCalledTimes(1);
    expect((await events(logger)).filter((event) => event.event === "job.needs_human")).toHaveLength(1);
  });

  it("stops starting jobs at NIGHT_MAX_JOBS", async () => {
    const steps = fakeSteps(plan(3));
    const { result, logger } = await execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_JOBS", jobsAttempted: 2, jobsMerged: 2 });
    expect(steps.surgeon).toHaveBeenCalledTimes(2);
    expect((await events(logger)).at(-1)?.detail?.reason).toBe("NIGHT_MAX_JOBS");
  });

  it("enforces NIGHT_MAX_HOURS with the injected clock", async () => {
    let current = new Date(NOW).getTime();
    const steps = fakeSteps(plan(2));
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 2 * 60 * 60 * 1000;
      return passingMerge(job);
    });
    const { result } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "1" },
      now: () => new Date(current),
    });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_HOURS", jobsAttempted: 1, jobsMerged: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("resumes with two jobs done, skips them, and runs only the remaining job", async () => {
    const first = fakeSteps(plan(3));
    await execute(first, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    const resumed = fakeSteps(plan(3));
    resumed.triage = vi.fn(async () => { throw new Error("triage must be skipped"); });
    resumed.planner = vi.fn(async () => { throw new Error("planner must be skipped"); });
    const { result, logger } = await execute(resumed);
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 3, jobsMerged: 3 });
    expect(resumed.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J03"]);
    const resumedEvent = (await events(logger)).find((event) => event.event === "night.resumed");
    expect(resumedEvent?.detail?.message).toMatch(/^resumed at job 3 of 3, \d+ steps skipped$/);
  });
});

describe("CLI", () => {
  it("prints events and returns zero for a completed night", async () => {
    let output = "";
    const code = await runCli({
      env,
      runsDir: path.join(tmpDir, "cli-runs"),
      now: fixedNow,
      stdout: { write: (text: string) => { output += text; } },
      run: async ({ logger }) => {
        await logger?.log({ agent: "night", event: "night.finished" });
        return { reason: "plan_complete", jobsAttempted: 0, jobsMerged: 0, jobsNeedsHuman: 0, jobsSkipped: 0, runStamp: "test" };
      },
    });
    expect(code).toBe(0);
    expect(output).toContain("night.finished");
  });

  it("returns one for an unhandled crash", async () => {
    let errors = "";
    const code = await runCli({
      runsDir: path.join(tmpDir, "cli-runs"),
      stderr: { write: (text: string) => { errors += text; } },
      run: async () => { throw new Error("boom"); },
    });
    expect(code).toBe(1);
    expect(errors).toContain("boom");
  });
});
