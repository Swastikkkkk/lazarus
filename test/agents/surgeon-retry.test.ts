import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Job } from "../../src/agents/planner.js";
import {
  buildResumePrompt,
  RESUME_PROMPT_INTRO,
  runSurgeon,
  type CommandRunner,
  type GitOutcome,
  type GitRunner,
  type TirionCommandOptions,
} from "../../src/agents/surgeon.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-surgeon-retry-"));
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

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");
const START_MS = Date.parse("2026-12-19T21:04:11.532Z");
/** The default try budget: 90 minutes, as LAZARUS_SURGEON_TIMEOUT_MINUTES is unset here. */
const BUDGET_MS = 90 * 60 * 1000;
const MODELS = "nvidia|model-a nvidia2|model-b";
const JOB: Job = {
  id: "J01",
  concern: "security",
  title: "Upgrade tough-cookie",
  doneCondition: "npm audit reports no advisories for tough-cookie",
  branch: "lazarus/job-J01",
  tirionPrompt: "Fix tough-cookie\nDone when npm audit is clean.",
};
const ENV: NodeJS.ProcessEnv = {
  PATH: "/test/bin",
  HOME: "/test/home",
  NVIDIA_API_KEY: "test-nvidia-key",
  TIRION_SETTINGS_PATH: "/test/tirion-settings.json",
  TIRION_PROVIDER_PROFILE: "nvidia",
  TIRION_BASE_MODEL: "test-model",
  TARGET_BRANCH: "patient-main",
};

const workspaceDir = () => path.join(tmpDir, "workspace");
const patientPath = () => path.join(workspaceDir(), "target", "request");
const worktreePath = (jobId: string) => path.join(workspaceDir(), "worktrees", jobId);
const stateDir = () => path.join(tmpDir, "runs", "state");
const success = (stdout = ""): GitOutcome => ({ exitCode: 0, stdout, stderr: "" });
const DELTA = '{"type":"text_delta","data":{"text":"working"}}';
const STREAM_HEADER = '{"type":"stream_header","data":{"session_id":"sess_abc123"}}';

interface FakeGitOptions {
  registered?: boolean;
  statuses?: string[];
}

function fakeGit(options: FakeGitOptions = {}) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const statuses = options.statuses ?? [""];
  let statusIndex = 0;
  const runner: GitRunner = async (args, cwd) => {
    calls.push({ args: [...args], cwd });
    const key = args.join(" ");
    if (key === "worktree list --porcelain") {
      return success(options.registered ? `worktree ${worktreePath(JOB.id)}\n` : "");
    }
    if (args[0] === "worktree" && args[1] === "add") {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (key === "status --porcelain") {
      const status = statuses[Math.min(statusIndex, statuses.length - 1)];
      statusIndex += 1;
      return success(status);
    }
    if (args[0] === "commit") {
      return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (key === "rev-parse HEAD") {
      return success("abc123def456\n");
    }
    return success();
  };
  return { runner, calls };
}

/** A fake clock the scripted runner advances, so tries can use up their budget. */
interface Clock {
  now: () => Date;
  advance: (ms: number) => void;
}

function makeClock(): Clock {
  let currentMs = START_MS;
  return {
    now: () => new Date(currentMs),
    advance: (ms: number) => {
      currentMs += ms;
    },
  };
}

interface TirionStep {
  /** Lines streamed to the jsonl before the process exits. */
  lines?: string[];
  exitCode?: number;
  /** The wall-clock duration the process reports, in milliseconds. */
  durationMs?: number;
  /** How much the fake clock advances while this run goes on. */
  elapsedMs?: number;
}

/** A command runner that walks one scripted outcome per launch, like surgeon.test.ts does. */
function scriptedTirion(clock: Clock, steps: TirionStep[]) {
  const calls: Array<{ file: string; args: string[]; options: TirionCommandOptions }> = [];
  const runner: CommandRunner = async (file, args, options) => {
    calls.push({ file, args: [...args], options });
    const step = steps[calls.length - 1];
    if (step === undefined) {
      throw new Error(`unexpected Tirion launch number ${calls.length}`);
    }
    for (const line of step.lines ?? []) {
      await options.onStdoutChunk?.(`${line}\n`);
    }
    clock.advance(step.elapsedMs ?? 0);
    return {
      exitCode: step.exitCode ?? 0,
      stdout: (step.lines ?? []).join("\n"),
      stderr: "",
      duration: step.durationMs ?? 10,
      answer: "Fixed tough-cookie.\n",
    };
  };
  return { runner, calls };
}

function openLogger() {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

function openCheckpoints(stateName: string) {
  return CheckpointStore.open({
    statePath: path.join(tmpDir, "state", stateName),
    runId: "night-test",
    now: FIXED_NOW,
    onRecoveryIssue: () => {},
  });
}

async function readEvents(logger: JsonlLogger) {
  await logger.flush();
  const text = await fs.readFile(logger.jsonlPath, "utf8");
  return text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { event: string; job?: string; detail?: Record<string, unknown> });
}

async function writeState(name: string, content: string): Promise<void> {
  await fs.mkdir(stateDir(), { recursive: true });
  await fs.writeFile(path.join(stateDir(), name), content, "utf8");
}

/** The worktree on disk for one job, optionally with a package.json, lockfile and node_modules. */
async function makeWorktree(
  jobId: string,
  options: { packageJson?: boolean; lockfile?: boolean; nodeModules?: boolean } = {},
): Promise<void> {
  const dir = worktreePath(jobId);
  await fs.mkdir(dir, { recursive: true });
  if (options.packageJson === true) {
    await fs.writeFile(path.join(dir, "package.json"), '{"name":"patient"}', "utf8");
  }
  if (options.lockfile === true) {
    await fs.writeFile(path.join(dir, "package-lock.json"), "{}", "utf8");
  }
  if (options.nodeModules === true) {
    await fs.mkdir(path.join(dir, "node_modules"), { recursive: true });
  }
}

/** Attempt 1 of JOB: model-a uses up its whole budget, its jsonl carries a session id. */
async function runAttemptOneThatTimesOut(clock: Clock, logger: JsonlLogger, checkpointsState: string) {
  const attempt1 = scriptedTirion(clock, [
    {
      lines: [STREAM_HEADER],
      exitCode: 1,
      durationMs: BUDGET_MS,
      elapsedMs: BUDGET_MS,
    },
  ]);
  const result = await runSurgeon({
    job: JOB,
    patientPath: patientPath(),
    workspaceDir: workspaceDir(),
    env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
    logger,
    checkpoints: await openCheckpoints(checkpointsState),
    commandRunner: attempt1.runner,
    gitRunner: fakeGit({ statuses: [""] }).runner,
    now: clock.now,
    attempt: 1,
  });
  return { result, attempt1 };
}

describe("resuming a session that ran out of time", () => {
  it("continues the remembered session on the same model with the resume prompt", async () => {
    const clock = makeClock();
    const logger = openLogger();
    const first = await runAttemptOneThatTimesOut(clock, logger, "resume-a1.json");
    expect(first.result).toMatchObject({
      status: "failed",
      exitCode: 1,
      error: "Tirion ran out of time before changing anything",
    });
    expect(first.attempt1.calls).toHaveLength(1);
    expect(first.attempt1.calls[0].args).toContain("model-a");
    // The try's session and its ending are remembered next to the model.
    const saved = JSON.parse(
      await fs.readFile(path.join(stateDir(), "surgeon-last-model.json"), "utf8"),
    ) as {
      runId: string;
      lastModels: Record<string, string>;
      sessions: Record<string, { ended: string; sessionId?: string }>;
    };
    expect(saved).toMatchObject({
      runId: "night-test",
      lastModels: { J01: "nvidia|model-a" },
      sessions: { J01: { ended: "time", sessionId: "sess_abc123" } },
    });

    const attempt2 = scriptedTirion(clock, [{ lines: [DELTA], exitCode: 0, durationMs: 10 }]);
    const second = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
      logger,
      checkpoints: await openCheckpoints("resume-a2.json"),
      commandRunner: attempt2.runner,
      gitRunner: fakeGit({ statuses: [""] }).runner,
      now: clock.now,
      attempt: 2,
    });
    expect(second).toMatchObject({ status: "no_change" });
    expect(attempt2.calls).toHaveLength(1);
    const args = attempt2.calls[0].args;
    expect(args.slice(0, 2)).toEqual(["--resume", "sess_abc123"]);
    expect(args[2]).toBe("--prompt");
    expect(args[3]).toBe(buildResumePrompt(JOB));
    expect(args[3]).toContain(RESUME_PROMPT_INTRO);
    expect(args).toContain("model-a");
  });

  it("logs surgeon.resume_failed and moves to the next model when the resumed run fails fast", async () => {
    const clock = makeClock();
    const logger = openLogger();
    await runAttemptOneThatTimesOut(clock, logger, "resume-failed-a1.json");

    const attempt2 = scriptedTirion(clock, [
      { lines: [], exitCode: 1, durationMs: 10 },
      { lines: [DELTA], exitCode: 0, durationMs: 10 },
    ]);
    const second = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
      logger,
      checkpoints: await openCheckpoints("resume-failed-a2.json"),
      commandRunner: attempt2.runner,
      gitRunner: fakeGit({ statuses: ["", " M package.json\n"] }).runner,
      now: clock.now,
      attempt: 2,
    });
    // The resumed model-a failed fast on a clean worktree: it is logged as a
    // resume failure and model-b takes over without any --resume pair.
    expect(second).toMatchObject({ status: "committed", commitSha: "abc123def456" });
    expect(attempt2.calls).toHaveLength(2);
    expect(attempt2.calls[1].args[0]).toBe("--prompt");
    expect(attempt2.calls[1].args).not.toContain("--resume");
    expect(attempt2.calls[1].args).toContain("model-b");
    expect(attempt2.calls[1].args).toContain("nvidia2");
    const events = await readEvents(logger);
    const resumeFailed = events.filter((event) => event.event === "surgeon.resume_failed");
    expect(resumeFailed).toHaveLength(1);
    expect(resumeFailed[0]).toMatchObject({
      job: "J01",
      detail: { model: "model-a", profile: "nvidia", afterSeconds: 0, exitCode: 1 },
    });
    expect(events.find((event) => event.event === "surgeon.model_failed_fast")).toBeUndefined();
    expect(events.find((event) => event.event === "surgeon.model_benched")).toBeUndefined();
  });
});

describe("benching a model that fails fast", () => {
  it("benches model-a after two fast failures and starts the next job straight on model-b", async () => {
    const clock = makeClock();
    const logger = openLogger();
    const jobs = ["J01", "J02", "J03"].map((id) => ({ ...JOB, id, branch: `lazarus/job-${id}` }));

    // J01 and J02: model-a exits 1 within two seconds on a clean worktree, then model-b answers.
    const j01 = scriptedTirion(clock, [
      { lines: [], exitCode: 1, durationMs: 10 },
      { lines: [DELTA], exitCode: 0, durationMs: 10 },
    ]);
    const j02 = scriptedTirion(clock, [
      { lines: [], exitCode: 1, durationMs: 10 },
      { lines: [DELTA], exitCode: 0, durationMs: 10 },
    ]);
    const j03 = scriptedTirion(clock, [{ lines: [DELTA], exitCode: 0, durationMs: 10 }]);

    for (const [index, job] of jobs.entries()) {
      const runner = index === 0 ? j01 : index === 1 ? j02 : j03;
      const result = await runSurgeon({
        job,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
        logger,
        checkpoints: await openCheckpoints(`bench-${job.id}.json`),
        commandRunner: runner.runner,
        gitRunner: fakeGit({ statuses: [""] }).runner,
        now: clock.now,
      });
      expect(result).toMatchObject({ status: "no_change" });
    }

    expect(j01.calls).toHaveLength(2);
    expect(j01.calls[0].args).toContain("model-a");
    expect(j01.calls[1].args).toContain("model-b");
    expect(j02.calls).toHaveLength(2);
    expect(j02.calls[0].args).toContain("model-a");
    expect(j02.calls[1].args).toContain("model-b");
    // J03: model-a is benched, so the try goes straight to model-b.
    expect(j03.calls).toHaveLength(1);
    expect(j03.calls[0].args).toContain("model-b");
    expect(j03.calls[0].args).not.toContain("model-a");

    const events = await readEvents(logger);
    const benched = events.filter((event) => event.event === "surgeon.model_benched");
    expect(benched).toHaveLength(1);
    expect(benched[0].job).toBe("J02");
    expect(benched[0].detail).toMatchObject({ model: "model-a", profile: "nvidia", count: 2 });
  });
});

describe("preparing the worktree install", () => {
  it("runs the install once before Tirion with PATH and HOME only, and skips it when node_modules exists", async () => {
    const clock = makeClock();
    const logger = openLogger();

    // J01: a package.json and no node_modules — the install runs once before Tirion.
    await makeWorktree("J01", { packageJson: true });
    const a = scriptedTirion(clock, [
      { exitCode: 0, durationMs: 5 },
      { lines: [DELTA], exitCode: 0, durationMs: 5 },
    ]);
    const resultA = await runSurgeon({
      job: { ...JOB, id: "J01", branch: "lazarus/job-J01" },
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
      logger,
      checkpoints: await openCheckpoints("install-a.json"),
      commandRunner: a.runner,
      gitRunner: fakeGit({ statuses: [""] }).runner,
      now: clock.now,
    });
    expect(resultA).toMatchObject({ status: "no_change" });
    expect(a.calls).toHaveLength(2);
    expect(a.calls[0].file).toBe("npm");
    expect(a.calls[0].args).toEqual(["install"]);
    // The install scripts never see the model API keys: only PATH and HOME.
    expect(a.calls[0].options.env).toEqual({ PATH: "/test/bin", HOME: "/test/home" });
    expect(a.calls[0].options.env).not.toHaveProperty("NVIDIA_API_KEY");
    // Tirion itself still gets its full environment.
    expect(a.calls[1].args[0]).toBe("--prompt");
    expect(a.calls[1].options.env).toHaveProperty("NVIDIA_API_KEY");

    // J02: node_modules is there — no install runs.
    await makeWorktree("J02", { packageJson: true, nodeModules: true });
    const b = scriptedTirion(clock, [{ lines: [DELTA], exitCode: 0, durationMs: 5 }]);
    const resultB = await runSurgeon({
      job: { ...JOB, id: "J02", branch: "lazarus/job-J02" },
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
      logger,
      checkpoints: await openCheckpoints("install-b.json"),
      commandRunner: b.runner,
      gitRunner: fakeGit({ statuses: [""] }).runner,
      now: clock.now,
    });
    expect(resultB).toMatchObject({ status: "no_change" });
    expect(b.calls).toHaveLength(1);
    expect(b.calls[0].args[0]).toBe("--prompt");

    const events = await readEvents(logger);
    const prepared = events.filter((event) => event.event === "surgeon.prepared");
    expect(prepared).toHaveLength(1);
    expect(prepared[0]).toMatchObject({
      job: "J01",
      detail: { command: "npm install", exitCode: 0, ok: true },
    });
    expect(events.filter((event) => event.event === "surgeon.prepared" && event.job === "J02")).toHaveLength(0);
  });

  it("logs ok false when the install fails and Tirion still runs", async () => {
    const clock = makeClock();
    const logger = openLogger();
    await makeWorktree("J03", { packageJson: true });
    const runner = scriptedTirion(clock, [
      { exitCode: 1, durationMs: 5 },
      { lines: [DELTA], exitCode: 0, durationMs: 5 },
    ]);
    const result = await runSurgeon({
      job: { ...JOB, id: "J03", branch: "lazarus/job-J03" },
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
      logger,
      checkpoints: await openCheckpoints("install-c.json"),
      commandRunner: runner.runner,
      gitRunner: fakeGit({ statuses: [""] }).runner,
      now: clock.now,
    });
    expect(result).toMatchObject({ status: "no_change" });
    expect(runner.calls).toHaveLength(2);
    expect(runner.calls[0].file).toBe("npm");
    expect(runner.calls[1].args[0]).toBe("--prompt");
    const events = await readEvents(logger);
    const prepared = events.find((event) => event.event === "surgeon.prepared");
    expect(prepared).toMatchObject({
      job: "J03",
      detail: { command: "npm install", exitCode: 1, ok: false },
    });
  });
});

describe("broken memory files", () => {
  it("treats a broken surgeon-last-model.json as empty", async () => {
    const clock = makeClock();
    const badFiles = [
      "not json at all\n",
      // A resumable session for another night: honored would mean a --resume pair.
      JSON.stringify({
        runId: "other-night",
        lastModels: { JR1: "nvidia|model-a" },
        sessions: { JR1: { ended: "time", sessionId: "sess_abc123" } },
      }),
      // This night, but the values are of the wrong types.
      JSON.stringify({ runId: "night-test", lastModels: { JR2: 42 }, sessions: { JR2: { ended: 5, sessionId: 7 } } }),
    ];
    for (const [index, content] of badFiles.entries()) {
      await writeState("surgeon-last-model.json", content);
      const job = { ...JOB, id: `JR${index}`, branch: `lazarus/job-JR${index}` };
      const tirion = scriptedTirion(clock, [{ lines: [DELTA], exitCode: 0, durationMs: 5 }]);
      const result = await runSurgeon({
        job,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
        logger: openLogger(),
        checkpoints: await openCheckpoints(`bad-last-${index}.json`),
        commandRunner: tirion.runner,
        gitRunner: fakeGit({ statuses: [""] }).runner,
        now: clock.now,
        attempt: 2,
      });
      expect(result).toMatchObject({ status: "no_change" });
      // Nothing is remembered: the try starts at the top, model-a, without --resume.
      expect(tirion.calls).toHaveLength(1);
      expect(tirion.calls[0].args[0]).toBe("--prompt");
      expect(tirion.calls[0].args).toContain("model-a");
    }
  });

  it("treats a broken surgeon-benched-models.json as empty", async () => {
    const clock = makeClock();
    const badFiles = [
      "not json at all\n",
      // A benched model-a for another night: honored would skip straight to model-b.
      JSON.stringify({ runId: "other-night", counts: { "nvidia|model-a": 5 } }),
      // This night, but the count is of the wrong type.
      JSON.stringify({ runId: "night-test", counts: { "nvidia|model-a": "lots" } }),
    ];
    for (const [index, content] of badFiles.entries()) {
      await writeState("surgeon-benched-models.json", content);
      const job = { ...JOB, id: `JB${index}`, branch: `lazarus/job-JB${index}` };
      const tirion = scriptedTirion(clock, [{ lines: [DELTA], exitCode: 0, durationMs: 5 }]);
      const result = await runSurgeon({
        job,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_MODELS: MODELS },
        logger: openLogger(),
        checkpoints: await openCheckpoints(`bad-bench-${index}.json`),
        commandRunner: tirion.runner,
        gitRunner: fakeGit({ statuses: [""] }).runner,
        now: clock.now,
      });
      expect(result).toMatchObject({ status: "no_change" });
      // Nothing is benched: model-a runs instead of being skipped for model-b.
      expect(tirion.calls).toHaveLength(1);
      expect(tirion.calls[0].args).toContain("model-a");
      expect(tirion.calls[0].args).not.toContain("model-b");
    }
  });
});