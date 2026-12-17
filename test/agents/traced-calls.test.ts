/**
 * The traced Omega agent calls: traced is replaced here with a fake that
 * returns fixed ids, and the ids must reach each step's JSONL event and its
 * checkpoint detail; a step whose traced run never produced one keeps null.
 */

import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/tracing.js", () => ({
  tracedCall: (_name: string, fn: () => Promise<unknown>) =>
    fn().then((value) => ({ value, traceId: "trace-fixed" })),
}));

import { runGate } from "../../src/agents/gate.js";
import { planJobsWithMode } from "../../src/agents/planner-agent.js";
import { runSurgeon, type CommandOutcome, type CommandRunner } from "../../src/agents/surgeon.js";
import type { GitOutcome, GitRunner } from "../../src/agents/surgeon.js";
import type { Job } from "../../src/agents/planner.js";
import type { PatientVitals } from "../../src/agents/triage.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-traced-"));
  previousOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega-home");
});

afterEach(async () => {
  if (previousOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = previousOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");

const JOB: Job = {
  id: "J01",
  concern: "build",
  title: "Make npm ci exit 0",
  doneCondition: "npm ci exits 0",
  branch: "lazarus/job-J01",
  tirionPrompt: "Fix the install\nDone when npm ci exits 0.",
};

const VITALS: PatientVitals = {
  patient: { repoUrl: "https://example.test/patient.git", branch: "main", repoPath: "workspace/target" },
  install: { command: "npm ci", exitCode: 1, ok: false },
  build: { command: "npm run build", exitCode: 0, ok: true },
  tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, parsed: true },
  audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
  outdated: { count: 0, names: [] },
  sonar: { status: "missing_config", missing: [] },
  recordedAt: "2026-12-19T21:04:11.532Z",
};

const SURGEON_ENV = {
  PATH: "/test/bin",
  HOME: "/test/home",
  TIRION_PROVIDER_PROFILE: "nvidia",
  TIRION_BASE_MODEL: "test-model",
};

const SONAR_ENV = {
  SONAR_TOKEN: "test-token",
  SONAR_ORGANIZATION: "test-org",
  SONAR_PROJECT_KEY_PATIENT: "test-org_request",
};

function openLogger(): JsonlLogger {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

async function openCheckpoints() {
  return CheckpointStore.open({
    statePath: path.join(tmpDir, "state", "night.json"),
    runId: "night-test",
    now: FIXED_NOW,
    onRecoveryIssue: () => {},
  });
}

async function readEvents(logger: JsonlLogger): Promise<Array<{ event: string; detail?: Record<string, unknown> }>> {
  await logger.flush();
  const text = await fs.readFile(logger.jsonlPath, "utf8");
  return text.trim().split("\n").map((line) => JSON.parse(line) as { event: string; detail?: Record<string, unknown> });
}

const success = (stdout = ""): GitOutcome => ({ exitCode: 0, stdout, stderr: "" });

function fakeGit(): GitRunner {
  return async (args) => {
    const key = args.join(" ");
    if (key === "worktree list --porcelain") return success("");
    if (key.startsWith("show-ref")) return { exitCode: 1, stdout: "", stderr: "" };
    if (key === "status --porcelain") return success(" M package.json\n");
    if (key === "rev-parse HEAD") return success("abc123def456\n");
    return success();
  };
}

function fakeCommand(): CommandRunner {
  return async (_file, _args, options) => {
    await options.onStdoutChunk?.('{"type":"summary","text":"done"}\n');
    const outcome: CommandOutcome = { exitCode: 0, stdout: "done", stderr: "", duration: 125, answer: "Fixed.\n" };
    return outcome;
  };
}

describe("the traced Omega agent calls", () => {
  it("logs the Planner's fixed trace id on planner.path when the agent path runs", async () => {
    const logger = openLogger();
    await planJobsWithMode({
      vitals: VITALS,
      env: { PLANNER_MODE: "agent", NVIDIA_API_KEY: "nvapi-test" },
      logger,
      plannerRunner: async () => ({
        content: JSON.stringify([{ id: "J01", kind: "build", title: "Make npm ci exit 0", priority: 1 }]),
      }),
    });
    const event = (await readEvents(logger)).find((logged) => logged.event === "planner.path");
    expect(event?.detail).toMatchObject({ path: "agent", traceId: "trace-fixed" });
  });

  it("keeps traceId null on planner.path when the runner fails and the fallback runs", async () => {
    const logger = openLogger();
    await planJobsWithMode({
      vitals: VITALS,
      env: { PLANNER_MODE: "agent", NVIDIA_API_KEY: "nvapi-test" },
      logger,
      plannerRunner: async () => {
        throw new Error("provider unreachable");
      },
    });
    const event = (await readEvents(logger)).find((logged) => logged.event === "planner.path");
    expect(event?.detail).toMatchObject({ path: "fallback", traceId: null });
  });

  it("logs and checkpoints the Surgeon's fixed Tirion trace id", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    await runSurgeon({
      job: JOB,
      patientPath: path.join(tmpDir, "target"),
      workspaceDir: path.join(tmpDir, "workspace"),
      env: SURGEON_ENV,
      logger,
      checkpoints,
      commandRunner: fakeCommand(),
      gitRunner: fakeGit(),
    });
    const event = (await readEvents(logger)).find((logged) => logged.event === "tirion.finished");
    expect(event?.detail).toMatchObject({ exitCode: 0, traceId: "trace-fixed" });
    const record = (await checkpoints.load()).find(
      (candidate) => candidate.jobId === "surgeon:J01" && candidate.step === "tirion",
    );
    expect(record?.detail).toMatchObject({ traceId: "trace-fixed" });
  });

  it("logs and checkpoints the Gate's fixed Sonar poll trace id", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const worktree = path.join(tmpDir, "workspace", "worktrees", JOB.id);
    await fs.mkdir(worktree, { recursive: true });
    const result = await runGate({
      job: JOB,
      workspaceDir: path.join(tmpDir, "workspace"),
      env: SONAR_ENV,
      logger,
      checkpoints,
      runner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
      fetchImpl: (async () =>
        new Response(JSON.stringify({ projectStatus: { status: "OK", conditions: [] } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
      now: () => 0,
    });
    expect(result.traceId).toBe("trace-fixed");
    const event = (await readEvents(logger)).find((logged) => logged.event === "gate.result");
    expect(event?.detail).toMatchObject({ status: "OK", passed: true, traceId: "trace-fixed" });
    const record = (await checkpoints.load()).find(
      (candidate) => candidate.jobId === "gate" && candidate.step === JOB.id,
    );
    expect(record?.detail).toMatchObject({ traceId: "trace-fixed" });
  });
});
