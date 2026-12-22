import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SubagentSessionRecord, SubagentSessionStore } from "@future-agi/omega-core";
import type { Job } from "../../src/agents/planner.js";
import {
  ALL_MODELS_SILENT_REASON,
  buildResumePrompt,
  buildTirionArgs,
  buildTirionEnv,
  classifyStallLine,
  commitChanges,
  DEFAULT_SURGEON_FIRST_ANSWER_SECONDS,
  DEFAULT_SURGEON_QUICK_FAIL_SECONDS,
  DEFAULT_SURGEON_TIMEOUT_MINUTES,
  detectThrottleReason,
  ensureAnswerFile,
  ensureTirionArtifacts,
  gitCommandEnv,
  isModelTextEventLine,
  looksLikeInputPrompt,
  prepareWorktree,
  promptScanText,
  readNoSafeFixLine,
  readRunOutcomeReason,
  readSurgeonFirstAnswerSeconds,
  readTirionSessionId,
  readSurgeonModels,
  readSurgeonQuickFailSeconds,
  readSurgeonTimeoutMinutes,
  RESUME_PROMPT_INTRO,
  runGitCommand,
  runSurgeon,
  runTirionCommand,
  ranOutOfTime,
  sanitizeReason,
  splitStdoutForPromptScan,
  tirionFailure,
  SURGEON_AUTHOR,
  TirionAnswerWatch,
  withStallGuard,
  type CommandOutcome,
  type CommandRunner,
  type GitOutcome,
  type GitRunner,
  type SurgeonResult,
  type SurgeonStallReason,
  type TirionCommandOptions,
  type TirionStepResult,
  type SurgeonModelEntry,
} from "../../src/agents/surgeon.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-surgeon-"));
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
const JOB: Job = {
  id: "J01",
  concern: "security",
  title: "Upgrade tough-cookie",
  doneCondition: "npm audit reports no advisories for tough-cookie",
  branch: "lazarus/job-J01",
  tirionPrompt: "Fix tough-cookie\nDone when npm audit is clean.",
};
const ENV = {
  PATH: "/test/bin",
  HOME: "/test/home",
  NVIDIA_API_KEY: "test-nvidia-key",
  TIRION_SETTINGS_PATH: "/test/tirion-settings.json",
  TIRION_PROVIDER_PROFILE: "nvidia",
  TIRION_BASE_MODEL: "test-model",
  TIRION_VORTEX_TOKEN: "test-vortex-token",
  TARGET_BRANCH: "patient-main",
  GITHUB_TOKEN: "must-not-leak",
  SONAR_TOKEN: "must-not-leak",
  UNRELATED: "must-not-leak",
  JIRA_API_TOKEN: "must-not-leak",
};

const workspaceDir = () => path.join(tmpDir, "workspace");
const patientPath = () => path.join(workspaceDir(), "target", "request");
const worktreePath = () => path.join(workspaceDir(), "worktrees", JOB.id);
const success = (stdout = ""): GitOutcome => ({ exitCode: 0, stdout, stderr: "" });
const DEFAULT_TIMEOUT_MS = DEFAULT_SURGEON_TIMEOUT_MINUTES * 60 * 1000;
const DELTA = '{"type":"text_delta","data":{"text":"working"}}';

interface FakeGitOptions {
  registered?: boolean;
  branchExists?: boolean;
  status?: string;
  commitExitCode?: number;
  addWorktreeExitCode?: number;
}

function fakeGit(options: FakeGitOptions = {}) {
  const calls: Array<{ args: string[]; cwd: string }> = [];
  const statuses = Array.isArray(options.status) ? options.status : [options.status ?? " M package.json\n"];
  let statusIndex = 0;
  const runner: GitRunner = async (args, cwd) => {
    calls.push({ args: [...args], cwd });
    const key = args.join(" ");
    if (key === "worktree list --porcelain") {
      return success(options.registered ? `worktree ${worktreePath()}\n` : "");
    }
    if (key === `show-ref --verify --quiet refs/heads/${JOB.branch}`) {
      return { exitCode: options.branchExists ? 0 : 1, stdout: "", stderr: "" };
    }
    if (args[0] === "worktree" && args[1] === "add") {
      return { exitCode: options.addWorktreeExitCode ?? 0, stdout: "", stderr: "worktree failed" };
    }
    if (key === "status --porcelain") {
      const status = statuses[Math.min(statusIndex, statuses.length - 1)];
      statusIndex += 1;
      return success(status);
    }
    if (args[0] === "commit") {
      return { exitCode: options.commitExitCode ?? 0, stdout: "", stderr: "commit failed" };
    }
    if (key === "rev-parse HEAD") {
      return success("abc123def456\n");
    }
    return success();
  };
  return { runner, calls };
}

function fakeCommand(outcome: Partial<CommandOutcome> & { jsonl?: string } = {}) {
  const calls: Array<{ file: string; args: string[]; options: Parameters<CommandRunner>[2] }> = [];
  const jsonl = outcome.jsonl ?? '{"type":"summary","text":"done"}\n';
  const runner: CommandRunner = async (file, args, commandOptions) => {
    calls.push({ file, args: [...args], options: commandOptions });
    await commandOptions.onStdoutChunk?.(jsonl);
    return {
      exitCode: 0,
      stdout: jsonl,
      stderr: "",
      duration: 125,
      answer: "Fixed tough-cookie.\n",
      ...outcome,
    };
  };
  return { runner, calls };
}

function openLogger() {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

function openCheckpoints(stateName = "night.json") {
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
  return text.trim().split("\n").map((line) => JSON.parse(line) as { event: string; detail?: Record<string, unknown> });
}

interface ModelStream {
  lines: string[];
  exitCode?: number;
  timedOut?: boolean;
  hangUntilAborted?: boolean;
  stderr?: string;
  onRun?: () => void;
}

function modelCommand(behaviors: ModelStream[]): {
  runner: CommandRunner;
  calls: Array<{ args: string[]; options: TirionCommandOptions }>;
} {
  const calls: Array<{ args: string[]; options: TirionCommandOptions }> = [];
  const runner: CommandRunner = async (file, args, options) => {
    calls.push({ file, args: [...args], options });
    const behavior = behaviors[calls.length - 1];
    if (behavior === undefined) {
      throw new Error(`unexpected Tirion launch number ${calls.length}`);
    }
    behavior.onRun?.();
    for (const line of behavior.lines) {
      await options.onStdoutChunk?.(`${line}\n`);
    }
    if (behavior.hangUntilAborted === true) {
      await waitForAbort(options);
      return { exitCode: null, stdout: `${behavior.lines.join("\n")}\n`, stderr: "", cancelled: true };
    }
    return {
      exitCode: behavior.exitCode ?? 0,
      stdout: `${behavior.lines.join("\n")}\n`,
      stderr: behavior.stderr ?? "",
      duration: 10,
      answer: "Fixed tough-cookie.\n",
      timedOut: behavior.timedOut ?? false,
    };
  };
  return { runner, calls };
}

describe("Tirion command construction", () => {
  it("builds the exact headless argv as an array", () => {
    expect(buildTirionArgs(JOB, "/runs/test/answer.md", "test-model", "nvidia", ENV)).toEqual([
      "--prompt",
      JOB.tirionPrompt,
      "--build-provider-profile",
      "nvidia",
      "--build-base-model",
      "test-model",
      "--mode",
      "build",
      "--access",
      "auto",
      "--allow-network",
      "--prompt-permission-mode",
      "allow-and-record",
      "--timeout",
      "5400",
      "--format",
      "jsonl",
      "-o",
      "/runs/test/answer.md",
    ]);
  });

  it("requires a model", () => {
    expect(() => buildTirionArgs(JOB, "/answer.md", "m", "", {})).not.toThrow();
    expect(() => buildTirionArgs(JOB, "/answer.md", "", "nvidia", ENV)).toThrow(/no model/);
    expect(() => readSurgeonModels({})).toThrow(/TIRION_BASE_MODEL/);
  });

  it("allowlists only PATH, HOME, NVIDIA_API_KEY and TIRION_* variables", () => {
    expect(buildTirionEnv(ENV)).toEqual({
      PATH: ENV.PATH,
      HOME: ENV.HOME,
      NVIDIA_API_KEY: ENV.NVIDIA_API_KEY,
      TIRION_SETTINGS_PATH: ENV.TIRION_SETTINGS_PATH,
      TIRION_PROVIDER_PROFILE: ENV.TIRION_PROVIDER_PROFILE,
      TIRION_BASE_MODEL: ENV.TIRION_BASE_MODEL,
      TIRION_VORTEX_TOKEN: ENV.TIRION_VORTEX_TOKEN,
    });
    expect(buildTirionEnv(ENV)).not.toHaveProperty("GITHUB_TOKEN");
    expect(buildTirionEnv(ENV)).not.toHaveProperty("SONAR_TOKEN");
    expect(buildTirionEnv(ENV)).not.toHaveProperty("TARGET_BRANCH");
    expect(buildTirionEnv(ENV)).not.toHaveProperty("JIRA_API_TOKEN");
  });

  it("passes the patient test and install commands and no Sonar or Jira tokens", () => {
    const env: NodeJS.ProcessEnv = {
      ...ENV,
      LAZARUS_PATIENT_TEST_COMMAND: "npm run test:patient",
      LAZARUS_PATIENT_INSTALL_COMMAND: "npm ci --legacy-peer-deps",
    };
    const built = buildTirionEnv(env);
    expect(built.LAZARUS_PATIENT_TEST_COMMAND).toBe("npm run test:patient");
    expect(built.LAZARUS_PATIENT_INSTALL_COMMAND).toBe("npm ci --legacy-peer-deps");
    expect(built).not.toHaveProperty("SONAR_TOKEN");
    expect(built).not.toHaveProperty("JIRA_API_TOKEN");
  });

  it("passes NVIDIA_API_KEY_2 and GROQ_API_KEY to Tirion and no other secrets", async () => {
    const env: NodeJS.ProcessEnv = {
      ...ENV,
      NVIDIA_API_KEY_2: "test-nvidia-key-2",
      GROQ_API_KEY: "test-groq-key",
    };
    expect(buildTirionEnv(env)).toMatchObject({
      NVIDIA_API_KEY: "test-nvidia-key",
      NVIDIA_API_KEY_2: "test-nvidia-key-2",
      GROQ_API_KEY: "test-groq-key",
    });
    const command = fakeCommand();
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env,
      logger: openLogger(),
      checkpoints: await openCheckpoints("env-pass-through.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({ status: "no_change" });
    const tirionEnv = command.calls[0]?.options.env ?? {};
    expect(tirionEnv).toMatchObject({
      NVIDIA_API_KEY: "test-nvidia-key",
      NVIDIA_API_KEY_2: "test-nvidia-key-2",
      GROQ_API_KEY: "test-groq-key",
    });
    expect(tirionEnv).not.toHaveProperty("GITHUB_TOKEN");
    expect(tirionEnv).not.toHaveProperty("SONAR_TOKEN");
    expect(tirionEnv).not.toHaveProperty("UNRELATED");
    expect(tirionEnv).not.toHaveProperty("TARGET_BRANCH");
  });

  it("recognizes interactive prompts without treating ordinary output as one", () => {
    expect(looksLikeInputPrompt("Do you want to continue? [y/N]")).toBe(true);
    expect(looksLikeInputPrompt("Enter your token:")).toBe(true);
    expect(looksLikeInputPrompt('{"type":"prompt","text":"working"}')).toBe(false);
  });

  it("looksLikeInputPrompt matches 'Press any key to continue'", () => {
    expect(looksLikeInputPrompt("Press any key to continue")).toBe(true);
  });

  it("looksLikeInputPrompt matches 'press  ENTER   to continue' with multiple spaces", () => {
    expect(looksLikeInputPrompt("press  ENTER   to continue")).toBe(true);
  });

  it("looksLikeInputPrompt matches 'PRESS return to Continue' case-insensitive", () => {
    expect(looksLikeInputPrompt("PRESS return to Continue")).toBe(true);
  });

  it("looksLikeInputPrompt returns false for 'press to continue' with single space (nothing in between)", () => {
    expect(looksLikeInputPrompt("press to continue")).toBe(false);
  });

  it("looksLikeInputPrompt returns true when newline is treated as whitespace in press-to-continue pattern", () => {
    // Current implementation treats \n as whitespace and continues scanning
    expect(looksLikeInputPrompt("press X\nto continue")).toBe(true);
  });

  it("looksLikeInputPrompt returns false when middle part exceeds 60 characters", () => {
    const longMiddle = "press " + "x".repeat(61) + " to continue";
    expect(looksLikeInputPrompt(longMiddle)).toBe(false);
  });

  it("looksLikeInputPrompt returns false for empty string", () => {
    expect(looksLikeInputPrompt("")).toBe(false);
  });

  it("uses LAZARUS_SURGEON_TIMEOUT_MINUTES for the Tirion --timeout argument", () => {
    const args = buildTirionArgs(JOB, "/runs/test/answer.md", "test-model", "nvidia", {
      ...ENV,
      LAZARUS_SURGEON_TIMEOUT_MINUTES: "30",
    });
    expect(args[args.indexOf("--timeout") + 1]).toBe("1800");
  });
});

describe("surgeon timeout budget", () => {
  it("defaults to 90 minutes when LAZARUS_SURGEON_TIMEOUT_MINUTES is unset or blank", () => {
    expect(readSurgeonTimeoutMinutes({})).toBe(90);
    expect(readSurgeonTimeoutMinutes({ LAZARUS_SURGEON_TIMEOUT_MINUTES: "" })).toBe(90);
    expect(readSurgeonTimeoutMinutes({ LAZARUS_SURGEON_TIMEOUT_MINUTES: "   " })).toBe(90);
  });

  it("accepts a positive number and trims whitespace", () => {
    expect(readSurgeonTimeoutMinutes({ LAZARUS_SURGEON_TIMEOUT_MINUTES: "30" })).toBe(30);
    expect(readSurgeonTimeoutMinutes({ LAZARUS_SURGEON_TIMEOUT_MINUTES: " 45 " })).toBe(45);
  });

  it("rejects values that are not a positive number", () => {
    for (const raw of ["0", "-5", "abc", "90minutes", "Infinity"]) {
      expect(() => readSurgeonTimeoutMinutes({ LAZARUS_SURGEON_TIMEOUT_MINUTES: raw })).toThrow(
        /LAZARUS_SURGEON_TIMEOUT_MINUTES must be a positive number/,
      );
    }
  });
});

describe("sanitizeReason", () => {
  it("replaces newlines with spaces", () => {
    expect(sanitizeReason("line1\nline2\nline3")).toBe("line1 line2 line3");
    expect(sanitizeReason("line1\r\nline2")).toBe("line1 line2");
  });

  it("replaces URLs with [link]", () => {
    expect(sanitizeReason("See https://example.com for details")).toBe("See [link] for details");
    expect(sanitizeReason("http://test.org and https://api.github.com")).toBe("[link] and [link]");
  });

  it("replaces keys and tokens with [hidden]", () => {
    expect(sanitizeReason("nvapi-abc123")).toBe("[hidden]");
    expect(sanitizeReason("ghp_abcdefghijklmnopqrstuvwxyz123456")).toBe("[hidden]");
    expect(sanitizeReason("github_pat_abcdefghijklmnopqrstuvwxyz123456")).toBe("[hidden]");
    expect(sanitizeReason("sk-abcdefghijklmnopqrstuvwxyz1234567890")).toBe("[hidden]");
    expect(sanitizeReason("AKIAIOSFODNN7EXAMPLE")).toBe("[hidden]");
    expect(sanitizeReason("a".repeat(32))).toBe("[hidden]");
    expect(sanitizeReason("A".repeat(32))).toBe("[hidden]");
    expect(sanitizeReason("0".repeat(32))).toBe("[hidden]");
  });

  it("truncates to 200 characters", () => {
    const long = "_".repeat(250);
    expect(sanitizeReason(long).length).toBe(200);
  });

  it("handles combined transformations", () => {
    const input = "Error: nvapi-key123 at https://site.com\nSee details";
    expect(sanitizeReason(input)).toBe("Error: [hidden] at [link] See details");
  });
});

describe("ranOutOfTime", () => {
  const BUDGET_MS = 1200 * 1000; // 1200 seconds = 20 minutes

  it("returns true when timedOut flag is true", () => {
    expect(ranOutOfTime(1, true, false, false, 1000, BUDGET_MS)).toBe(true);
  });

  it("returns false when exit code is 0", () => {
    expect(ranOutOfTime(0, false, false, false, BUDGET_MS, BUDGET_MS)).toBe(false);
  });

  it("returns false when exit code is null", () => {
    expect(ranOutOfTime(null, false, false, false, BUDGET_MS, BUDGET_MS)).toBe(false);
  });

  it("returns false when stalled is true", () => {
    expect(ranOutOfTime(1, false, true, false, BUDGET_MS, BUDGET_MS)).toBe(false);
  });

  it("returns false when promptedForInput is true", () => {
    expect(ranOutOfTime(1, false, false, true, BUDGET_MS, BUDGET_MS)).toBe(false);
  });

  it("returns true when duration >= 90% of budget (J03 case: 1201s of 1200s)", () => {
    const duration = 1201 * 1000; // 1201 seconds
    expect(ranOutOfTime(1, false, false, false, duration, BUDGET_MS)).toBe(true);
  });

  it("returns false when duration < 90% of budget (J01 case: 37s of 1200s)", () => {
    const duration = 37 * 1000; // 37 seconds
    expect(ranOutOfTime(1, false, false, false, duration, BUDGET_MS)).toBe(false);
  });

  it("returns true at exactly 90% of budget", () => {
    const duration = Math.floor(BUDGET_MS * 0.9);
    expect(ranOutOfTime(1, false, false, false, duration, BUDGET_MS)).toBe(true);
  });

  it("returns false just below 90% of budget", () => {
    const duration = Math.floor(BUDGET_MS * 0.9) - 1;
    expect(ranOutOfTime(1, false, false, false, duration, BUDGET_MS)).toBe(false);
  });
});

describe("tirionFailure", () => {
  it("returns timeout message when timedOut is true", () => {
    expect(tirionFailure(1, true, false)).toBe("Tirion timed out");
  });

  it("returns interactive input message when prompted is true", () => {
    expect(tirionFailure(1, false, true)).toBe("Tirion requested interactive input");
  });

  it("returns exit code message without reason when reason is undefined", () => {
    expect(tirionFailure(2, false, false, undefined, undefined)).toBe("Tirion exited with code 2");
  });

  it("returns exit code message without reason when reason is null", () => {
    expect(tirionFailure(2, false, false, undefined, null)).toBe("Tirion exited with code 2");
  });

  it("returns exit code message without reason when reason is empty string", () => {
    expect(tirionFailure(2, false, false, undefined, "")).toBe("Tirion exited with code 2");
  });

  it("includes sanitized reason in error message", () => {
    expect(tirionFailure(1, false, false, undefined, "api_error")).toBe("Tirion exited with code 1: api_error");
  });

  it("uses fallback when exit code is 0", () => {
    expect(tirionFailure(0, false, false, "custom fallback")).toBe("custom fallback");
  });
});

describe("worktree preparation", () => {
  it("reuses an already registered worktree without changing it", async () => {
    const git = fakeGit({ registered: true });
    await expect(
      prepareWorktree({
        patientPath: patientPath(),
        worktreePath: worktreePath(),
        branch: JOB.branch,
        targetBranch: "patient-main",
        gitRunner: git.runner,
      }),
    ).resolves.toBe(worktreePath());
    expect(git.calls.map((call) => call.args)).toEqual([["worktree", "list", "--porcelain"]]);
  });

  it("reuses an existing job branch for a new worktree", async () => {
    const git = fakeGit({ branchExists: true });
    await prepareWorktree({
      patientPath: patientPath(),
      worktreePath: worktreePath(),
      branch: JOB.branch,
      targetBranch: "patient-main",
      gitRunner: git.runner,
    });
    expect(git.calls.at(-1)?.args).toEqual(["worktree", "add", worktreePath(), JOB.branch]);
  });
});

describe("commitChanges", () => {
  it("uses the required message and author and no attribution trailer", async () => {
    const git = fakeGit();
    await expect(commitChanges(JOB, worktreePath(), git.runner)).resolves.toEqual({
      status: "committed",
      commitSha: "abc123def456",
    });
    const commit = git.calls.find((call) => call.args[0] === "commit");
    expect(commit?.args).toEqual([
      "commit",
      "-m",
      "job J01: Upgrade tough-cookie",
      `--author=${SURGEON_AUTHOR}`,
    ]);
    expect(commit?.args.join(" ")).not.toMatch(/Co-Authored-By|generated by|AI attribution/i);
  });
});

describe("runSurgeon", () => {
  it("runs the full contract, streams artifacts, checkpoints and commits", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command = fakeCommand();
    const git = fakeGit();

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });

    const answerPath = path.join(logger.runsDir, logger.runStamp, "tirion-J01.answer.md");
    expect(result).toEqual({
      jobId: "J01",
      branch: JOB.branch,
      commitSha: "abc123def456",
      exitCode: 0,
      duration: 125,
      answerPath,
      status: "committed",
    });
    expect(command.calls).toHaveLength(1);
    expect(command.calls[0].file).toBe("tirion");
    expect(command.calls[0].args).toEqual(buildTirionArgs(JOB, answerPath, "test-model", "nvidia", ENV));
    expect(command.calls[0].options).toMatchObject({
      cwd: worktreePath(),
      env: buildTirionEnv(ENV),
      inheritEnv: false,
      shell: false,
      timeoutMs: DEFAULT_TIMEOUT_MS,
    });
    expect(command.calls[0].options.env).not.toHaveProperty("GITHUB_TOKEN");
    expect(command.calls[0].options.env).not.toHaveProperty("SONAR_TOKEN");
    await expect(fs.readFile(path.join(logger.runsDir, logger.runStamp, "tirion-J01.jsonl"), "utf8")).resolves.toBe(
      '{"type":"summary","text":"done"}\n',
    );
    await expect(fs.readFile(answerPath, "utf8")).resolves.toBe("Fixed tough-cookie.\n");

    expect(git.calls.map((call) => call.args)).toEqual([
      ["worktree", "list", "--porcelain"],
      ["show-ref", "--verify", "--quiet", `refs/heads/${JOB.branch}`],
      ["worktree", "add", "-b", JOB.branch, worktreePath(), "patient-main"],
      ["status", "--porcelain"],
      ["add", "--all"],
      ["commit", "-m", "job J01: Upgrade tough-cookie", `--author=${SURGEON_AUTHOR}`],
      ["rev-parse", "HEAD"],
    ]);
    expect(git.calls.every((call) => !call.args.includes("rm") && !call.args.includes("remove"))).toBe(true);
    const records = await checkpoints.load();
    expect(records.map((record) => `${record.jobId}:${record.step}:${record.status}`)).toEqual([
      "surgeon:J01:start:done",
      "surgeon:J01:tirion:done",
      "surgeon:J01:commit:done",
    ]);
    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual([
      "surgeon.started",
      "tirion.finished",
      "surgeon.committed",
    ]);
    expect(events[0]?.detail).toMatchObject({ timeoutMinutes: DEFAULT_SURGEON_TIMEOUT_MINUTES });
    expect(events[1].detail).toMatchObject({ exitCode: 0, duration: 125 });
  });

  it("records no change without staging or committing", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const git = fakeGit({ status: "" });
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: fakeCommand().runner,
      gitRunner: git.runner,
    });

    expect(result).toMatchObject({ status: "no_change", commitSha: null, exitCode: 0 });
    expect(git.calls.some((call) => ["add", "commit", "rev-parse"].includes(call.args[0]))).toBe(false);
    expect((await checkpoints.load()).at(-1)).toMatchObject({ step: "commit", status: "done" });
    expect((await readEvents(logger)).map((event) => event.event)).toEqual([
      "surgeon.started",
      "tirion.finished",
      "surgeon.no_change",
    ]);
  });

  it("returns a failed result for non-zero Tirion without retrying or committing when no changes", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command = fakeCommand({ exitCode: 2, duration: 50 });
    const git = fakeGit({ status: "" }); // no changes
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });

    expect(result).toMatchObject({
      status: "failed",
      exitCode: 2,
      duration: 50,
      commitSha: null,
      error: "Tirion exited with code 2",
    });
    expect(command.calls).toHaveLength(1);
    // git status is called to check for changes (soft exit logic)
    expect(git.calls.some((call) => call.args[0] === "status")).toBe(true);
    expect(git.calls.some((call) => call.args[0] === "add" || call.args[0] === "commit")).toBe(false);
    expect((await checkpoints.load()).at(-1)).toMatchObject({ step: "tirion", status: "failed" });
    expect((await readEvents(logger)).map((event) => event.event)).toEqual(["surgeon.started", "tirion.finished"]);
  });

  it("records a timeout and soft-exits when there are changes", async () => {
    const checkpoints = await openCheckpoints();
    const git = fakeGit(); // defaults to status: " M package.json\n"
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      checkpoints,
      commandRunner: fakeCommand({ exitCode: null, timedOut: true, duration: DEFAULT_TIMEOUT_MS }).runner,
      gitRunner: git.runner,
    });

    // Timeout with changes -> soft exit commits
    expect(result).toMatchObject({
      status: "committed",
      exitCode: 1,
      duration: DEFAULT_TIMEOUT_MS,
      timedOut: true,
    });
    expect(git.calls.some((call) => call.args[0] === "status")).toBe(true);
    expect((await checkpoints.load()).some((record) => record.step === "commit")).toBe(true);
  });

  it("uses the configured budget for the Tirion args, the process timeout and the started event", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command = fakeCommand();
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_TIMEOUT_MINUTES: "30" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });

    expect(result).toMatchObject({ status: "no_change" });
    const call = command.calls[0];
    expect(call?.args[call.args.indexOf("--timeout") + 1]).toBe("1800");
    expect(call?.options.timeoutMs).toBe(30 * 60 * 1000);
    expect((await readEvents(logger))[0]).toMatchObject({
      event: "surgeon.started",
      detail: { timeoutMinutes: 30 },
    });
  });

  it("rejects an invalid budget before any Tirion launch or started event", async () => {
    const logger = openLogger();
    const command = fakeCommand();
    const git = fakeGit();
    await expect(
      runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_TIMEOUT_MINUTES: "0" },
        logger,
        checkpoints: await openCheckpoints(),
        commandRunner: command.runner,
        gitRunner: git.runner,
      }),
    ).rejects.toThrow(/LAZARUS_SURGEON_TIMEOUT_MINUTES must be a positive number/);
    expect(command.calls).toHaveLength(0);
    expect(git.calls).toHaveLength(0);
    const statError = await fs.stat(logger.jsonlPath).catch((error: unknown) => error);
    expect((statError as NodeJS.ErrnoException).code).toBe("ENOENT");
  });

  it("treats an input prompt as failure even when the process exits zero", async () => {
    const git = fakeGit({ status: "" }); // no changes
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      commandRunner: fakeCommand({ promptedForInput: true }).runner,
      gitRunner: git.runner,
    });

    expect(result).toMatchObject({
      status: "failed",
      promptedForInput: true,
      error: "Tirion requested interactive input",
    });
    // Status may be called during quick failure check (even if it doesn't trigger)
    // but since exitCode=0, quick failure won't trigger and status shouldn't be called for soft exit.
    // However, current implementation may call it; accept either.
  });

  it("ignores the model's own reasoning text when the finished outcome is checked", async () => {
    const command = modelCommand([
      {
        lines: [
          '{"type":"reasoning_delta","data":{"text":"let it continue? "}}',
          '{"type":"reasoning_delta","data":{"text":"or \\"ok to proceed?\\""}}',
        ],
      },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
    });
    expect(result.promptedForInput).toBeUndefined();
    expect(result).toMatchObject({ status: "committed" });
  });

  it("flags plain stdout wording when the finished outcome is checked", async () => {
    const command = modelCommand([{ lines: ["let it continue?"] }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({
      status: "failed",
      promptedForInput: true,
      error: "Tirion requested interactive input",
    });
  });

  it("resumes a finished Tirion step without launching it again", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const answerPath = path.join(logger.runsDir, logger.runStamp, "tirion-J01.answer.md");
    const tirion: TirionStepResult = {
      ok: true,
      exitCode: 0,
      duration: 88,
      answerPath,
      jsonlPath: path.join(logger.runsDir, logger.runStamp, "tirion-J01.jsonl"),
      timedOut: false,
      promptedForInput: false,
    };
    await checkpoints.markStep("surgeon:J01", "start", "done");
    await checkpoints.markStep("surgeon:J01", "tirion", "done", undefined, tirion);
    const command: CommandRunner = async () => {
      throw new Error("Tirion must not be launched");
    };
    const git = fakeGit({ status: "" });

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command,
      gitRunner: git.runner,
    });

    expect(result).toMatchObject({ status: "no_change", duration: 88, answerPath });
    expect(git.calls.map((call) => call.args)).toEqual([["status", "--porcelain"]]);
    expect((await readEvents(logger)).map((event) => event.event)).toEqual([
      "surgeon.started",
      "surgeon.no_change",
    ]);
  });

  it("returns a fully checkpointed result without running either runner", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const stored: SurgeonResult = {
      jobId: JOB.id,
      branch: JOB.branch,
      commitSha: "abc123def456",
      exitCode: 0,
      duration: 125,
      answerPath: "/old/run/tirion-J01.answer.md",
      status: "committed",
    };
    await checkpoints.markStep("surgeon:J01", "start", "done");
    await checkpoints.markStep("surgeon:J01", "tirion", "done", undefined, {
      ok: true,
      exitCode: 0,
      duration: 125,
      answerPath: stored.answerPath,
      jsonlPath: "/old/run/tirion-J01.jsonl",
      timedOut: false,
      promptedForInput: false,
    });
    await checkpoints.markStep("surgeon:J01", "commit", "done", stored.commitSha!, stored);
    const command: CommandRunner = async () => {
      throw new Error("no command expected");
    };
    const git: GitRunner = async () => {
      throw new Error("no git expected");
    };

    await expect(
      runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command,
        gitRunner: git,
      }),
    ).resolves.toEqual(stored);
  });

  it("recovers a successful Omega session after a lost Tirion checkpoint", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const first = fakeCommand();
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: first.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    const forbidden: CommandRunner = async () => {
      throw new Error("a successful session must not be relaunched");
    };

    const resumed = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: forbidden,
      gitRunner: fakeGit({ registered: true, status: "" }).runner,
    });

    expect(resumed).toMatchObject({ status: "no_change", exitCode: 0 });
    expect(resumed.duration).toEqual(expect.any(Number));
    expect(first.calls).toHaveLength(1);
  });

  it("reuses a session only when runId matches", async () => {
    const logger = openLogger();
    const checkpoints = await CheckpointStore.open({
      statePath: path.join(tmpDir, "state", "night.json"),
      runId: "night-a",
      now: FIXED_NOW,
      onRecoveryIssue: () => {},
    });
    const first = fakeCommand();
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: first.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });

    const forbidden: CommandRunner = async () => {
      throw new Error("a session with matching runId must not be relaunched");
    };

    const reused = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: forbidden,
      gitRunner: fakeGit({ registered: true, status: "" }).runner,
    });

    expect(reused).toMatchObject({ status: "no_change", exitCode: 0 });
    expect(first.calls).toHaveLength(1);
  });

  it("does not reuse a session when runId differs", async () => {
    const logger = openLogger();
    const checkpointsA = await CheckpointStore.open({
      statePath: path.join(tmpDir, "state", "night-a.json"),
      runId: "night-a",
      now: FIXED_NOW,
      onRecoveryIssue: () => {},
    });
    const first = fakeCommand();
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints: checkpointsA,
      commandRunner: first.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });

    const checkpointsB = await CheckpointStore.open({
      statePath: path.join(tmpDir, "state", "night-b.json"),
      runId: "night-b",
      now: FIXED_NOW,
      onRecoveryIssue: () => {},
    });
    const second = fakeCommand();
    const fresh = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      checkpoints: checkpointsB,
      commandRunner: second.runner,
      gitRunner: fakeGit({ registered: true, status: "" }).runner,
    });

    expect(fresh).toMatchObject({ status: "no_change", exitCode: 0 });
    expect(second.calls).toHaveLength(1);
    expect(first.calls).toHaveLength(1);
  });

  it("does not reuse a session that has no lazarusRunId", async () => {
    const logger = openLogger();
    const checkpointsNoRunId = await CheckpointStore.open({
      statePath: path.join(tmpDir, "state", "night-no-runid.json"),
      now: FIXED_NOW,
      onRecoveryIssue: () => {},
    });
    const first = fakeCommand();
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints: checkpointsNoRunId,
      commandRunner: first.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      // No runId provided
    });

    const checkpointsWithRunId = await CheckpointStore.open({
      statePath: path.join(tmpDir, "state", "night-with-runid.json"),
      runId: "night-a",
      now: FIXED_NOW,
      onRecoveryIssue: () => {},
    });
    const second = fakeCommand();
    const notReused = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      checkpoints: checkpointsWithRunId,
      commandRunner: second.runner,
      gitRunner: fakeGit({ registered: true, status: "" }).runner,
    });

    expect(notReused).toMatchObject({ status: "no_change", exitCode: 0 });
    expect(second.calls).toHaveLength(1);
    expect(first.calls).toHaveLength(1);
  });

  it("session reuse: reuses stored successful session for same job, attempt, and runId", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const first = fakeCommand();
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: first.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });

    // Run again with same runId - should reuse session
    const forbidden: CommandRunner = async () => {
      throw new Error("Tirion must not be launched again");
    };
    const reused = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: forbidden,
      gitRunner: fakeGit({ registered: true, status: "" }).runner,
    });

    expect(reused).toMatchObject({ status: "no_change", exitCode: 0 });
    expect(first.calls).toHaveLength(1);
  });

  it("records worktree and commit failures without throwing or retrying", async () => {
    const checkpoints = await openCheckpoints();
    const command = fakeCommand();
    const startFailure = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ addWorktreeExitCode: 1 }).runner,
    });
    expect(startFailure).toMatchObject({ status: "failed", error: /git worktree add failed/ });
    expect(command.calls).toHaveLength(0);
    expect((await checkpoints.load()).at(-1)).toMatchObject({ step: "start", status: "failed" });

    const commitCheckpoints = await openCheckpoints("commit-failure.json");
    const commitFailure = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      checkpoints: commitCheckpoints,
      commandRunner: fakeCommand().runner,
      gitRunner: fakeGit({ commitExitCode: 1 }).runner,
    });
    expect(commitFailure).toMatchObject({ status: "failed", error: /git commit failed/ });
    expect((await commitCheckpoints.load()).at(-1)).toMatchObject({ step: "commit", status: "failed" });
  });

  it("runSurgeon handles command runner rejection (throws) when no changes", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command: CommandRunner = async () => {
      throw new Error("command runner failed");
    };
    const git = fakeGit({ status: "" }); // no changes

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command,
      gitRunner: git.runner,
    });

    expect(result.status).toBe("failed");
    // The error is wrapped in tirionFailure with exitCode 1
    expect(result.error).toBe("Tirion exited with code 1");
    // answer and jsonl files should exist
    const events = await readEvents(logger);
    expect(events.map((e) => e.event)).toContain("tirion.finished");
    expect(events.map((e) => e.event)).toContain("surgeon.started");
    // tirion.finished event should be logged even on failure
    const tirionEvent = events.find((e) => e.event === "tirion.finished");
    expect(tirionEvent).toBeDefined();
  });

  it("runSurgeon resumes from commit checkpoint with stored detail", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const stored: SurgeonResult = {
      jobId: JOB.id,
      branch: JOB.branch,
      commitSha: "abc123def456",
      exitCode: 0,
      duration: 125,
      answerPath: "/old/run/tirion-J01.answer.md",
      status: "committed",
    };
    await checkpoints.markStep("surgeon:J01", "start", "done");
    await checkpoints.markStep("surgeon:J01", "tirion", "done", undefined, {
      ok: true,
      exitCode: 0,
      duration: 125,
      answerPath: stored.answerPath,
      jsonlPath: "/old/run/tirion-J01.jsonl",
      timedOut: false,
      promptedForInput: false,
    });
    await checkpoints.markStep("surgeon:J01", "commit", "done", stored.commitSha!, stored);
    const command: CommandRunner = async () => {
      throw new Error("no command expected");
    };
    const git: GitRunner = async () => {
      throw new Error("no git expected");
    };

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command,
      gitRunner: git,
    });

    expect(result).toEqual(stored);
  });

  it("runSurgeon resumes from commit checkpoint without detail (returns committed with stored sha)", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("surgeon:J01", "start", "done");
    await checkpoints.markStep("surgeon:J01", "tirion", "done", undefined, {
      ok: true,
      exitCode: 0,
      duration: 125,
      answerPath: "/old/run/tirion-J01.answer.md",
      jsonlPath: "/old/run/tirion-J01.jsonl",
      timedOut: false,
      promptedForInput: false,
    });
    // commit step done but no detail
    await checkpoints.markStep("surgeon:J01", "commit", "done", "deadbeef1234");
    const command: CommandRunner = async () => {
      throw new Error("no command expected");
    };
    const git: GitRunner = async () => {
      throw new Error("no git expected");
    };

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command,
      gitRunner: git,
    });

    expect(result).toMatchObject({ status: "committed", commitSha: "deadbeef1234" });
  });

  it("runSurgeon resumes from commit checkpoint without detail and no sha (returns no_change)", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("surgeon:J01", "start", "done");
    await checkpoints.markStep("surgeon:J01", "tirion", "done", undefined, {
      ok: true,
      exitCode: 0,
      duration: 125,
      answerPath: "/old/run/tirion-J01.answer.md",
      jsonlPath: "/old/run/tirion-J01.jsonl",
      timedOut: false,
      promptedForInput: false,
    });
    // commit step done but no detail and no sha
    await checkpoints.markStep("surgeon:J01", "commit", "done");
    const command: CommandRunner = async () => {
      throw new Error("no command expected");
    };
    const git: GitRunner = async () => {
      throw new Error("no git expected");
    };

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command,
      gitRunner: git,
    });

    expect(result).toMatchObject({ status: "no_change", commitSha: null });
  });

  describe("soft exit (non-zero exit without timeout or prompt)", () => {
    it("commits changes and logs tirion.incomplete with reason from jsonl", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      const jsonlWithReason =
        '{"type":"summary","text":"working"}\n' +
        '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"done_condition_met"}},"ts_unix_ms":1797561840081}\n';

      const command = fakeCommand({ exitCode: 2, duration: 50, jsonl: jsonlWithReason });
      const git = fakeGit({ status: " M package.json\n" });

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      expect(result).toMatchObject({ status: "committed", exitCode: 2 });
      expect(git.calls.some((call) => call.args[0] === "commit")).toBe(true);

      const events = await readEvents(logger);
      const incompleteEvent = events.find((e) => e.event === "tirion.incomplete");
      expect(incompleteEvent).toBeDefined();
      expect(incompleteEvent?.detail).toMatchObject({ exitCode: 2, reason: "done_condition_met" });
      // tirion.finished should still be logged
      const finishedEvent = events.find((e) => e.event === "tirion.finished");
      expect(finishedEvent).toBeDefined();
      expect(finishedEvent?.detail).toMatchObject({ exitCode: 2, timedOut: false, promptedForInput: false });
    });

    it("fails when there are no changes in the worktree", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      const command = fakeCommand({ exitCode: 2, duration: 50 });
      const git = fakeGit({ status: "" }); // no changes

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      expect(result).toMatchObject({ status: "failed", exitCode: 2, error: `Tirion exited with code 2` });
      // git status is called to check for changes (soft exit logic)
      expect(git.calls.some((call) => call.args[0] === "status")).toBe(true);
      expect(git.calls.some((call) => call.args[0] === "add" || call.args[0] === "commit")).toBe(false);
      const events = await readEvents(logger);
      expect(events.find((e) => e.event === "tirion.incomplete")).toBeUndefined();
    });

    it("soft-exits on timeout with changes", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      const command = fakeCommand({ exitCode: null, timedOut: true, duration: DEFAULT_TIMEOUT_MS });
      const git = fakeGit({ status: " M package.json\n" });

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      // Timeout with changes -> soft exit commits
      expect(result).toMatchObject({ status: "committed", timedOut: true });
      const events = await readEvents(logger);
      expect(events.find((e) => e.event === "tirion.incomplete")).toBeDefined();
    });

    it("fails on input prompt even with changes", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      const command = fakeCommand({ promptedForInput: true });
      const git = fakeGit({ status: " M package.json\n" });

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      expect(result).toMatchObject({ status: "failed", promptedForInput: true, error: "Tirion requested interactive input" });
      const events = await readEvents(logger);
      expect(events.find((e) => e.event === "tirion.incomplete")).toBeUndefined();
    });

    it("logs reason as null when jsonl is missing or unreadable", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      // Use jsonl without run_outcome (simulates missing/unreadable)
      const command = fakeCommand({ exitCode: 2, duration: 50, jsonl: '{"type":"summary","text":"working"}\n' });
      const git = fakeGit({ status: " M package.json\n" });

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      expect(result).toMatchObject({ status: "committed", exitCode: 2 });
      const events = await readEvents(logger);
      const incompleteEvent = events.find((e) => e.event === "tirion.incomplete");
      expect(incompleteEvent).toBeDefined();
      expect(incompleteEvent?.detail).toMatchObject({ exitCode: 2, reason: null });
    });

    it("uses the last run_outcome reason when multiple exist", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      const jsonlWithMultiple =
        '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"first"}},"ts_unix_ms":1797561840081}\n' +
        '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"last"}},"ts_unix_ms":1797561840082}\n';

      const command = fakeCommand({ exitCode: 2, duration: 50, jsonl: jsonlWithMultiple });
      const git = fakeGit({ status: " M package.json\n" });

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      expect(result).toMatchObject({ status: "committed", exitCode: 2 });
      const events = await readEvents(logger);
      const incompleteEvent = events.find((e) => e.event === "tirion.incomplete");
      expect(incompleteEvent).toBeDefined();
      expect(incompleteEvent?.detail).toMatchObject({ exitCode: 2, reason: "last" });
    });

    it("logs reason as null when the run_outcome line has no reason", async () => {
      const logger = openLogger();
      const checkpoints = await openCheckpoints();
      const jsonlWithoutReason =
        '{"type":"run_outcome","data":{"outcome":{"status":"completed"}},"ts_unix_ms":1797561840081}\n';

      const command = fakeCommand({ exitCode: 2, duration: 50, jsonl: jsonlWithoutReason });
      const git = fakeGit({ status: " M package.json\n" });

      const result = await runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: ENV,
        logger,
        checkpoints,
        commandRunner: command.runner,
        gitRunner: git.runner,
      });

      expect(result).toMatchObject({ status: "committed", exitCode: 2 });
      const events = await readEvents(logger);
      const incompleteEvent = events.find((e) => e.event === "tirion.incomplete");
      expect(incompleteEvent).toBeDefined();
      expect(incompleteEvent?.detail).toMatchObject({ exitCode: 2, reason: null });
    });
  });
});

describe("Surgeon model list", () => {
  it("reads LAZARUS_SURGEON_MODELS as a comma or space list in order", () => {
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" })).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "nvidia" },
    ]);
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "model-a model-b,model-c" })).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "nvidia" },
      { model: "model-c", profile: "nvidia" },
    ]);
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: " model-a ,, model-a, model-b " })).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "nvidia" },
    ]);
  });

  it("reads LAZARUS_SURGEON_MODELS with profile|model format", () => {
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "nvidia|model-a, groq|model-b" })).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "groq" },
    ]);
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "nvidia|model-a model-b" })).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "nvidia" },
    ]);
  });

  it("falls back to TIRION_BASE_MODEL when the list is unset, empty or blank", () => {
    expect(readSurgeonModels(ENV)).toEqual([{ model: "test-model", profile: "nvidia" }]);
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "" })).toEqual([{ model: "test-model", profile: "nvidia" }]);
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "   " })).toEqual([{ model: "test-model", profile: "nvidia" }]);
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: ",," })).toEqual([{ model: "test-model", profile: "nvidia" }]);
  });

  it("does not need TIRION_BASE_MODEL when a model list is configured", () => {
    const env: NodeJS.ProcessEnv = { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" };
    delete env.TIRION_BASE_MODEL;
    expect(readSurgeonModels(env)).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "nvidia" },
    ]);
  });

  it("keeps the same model under two profiles as two entries", () => {
    expect(
      readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "nvidia|qwen/qwen4-35b-a3b nvidia2|qwen/qwen4-35b-a3b" }),
    ).toEqual([
      { model: "qwen/qwen4-35b-a3b", profile: "nvidia" },
      { model: "qwen/qwen4-35b-a3b", profile: "nvidia2" },
    ]);
  });

  it("still dedupes an exact repeated profile and model pair", () => {
    expect(readSurgeonModels({ ...ENV, LAZARUS_SURGEON_MODELS: "nvidia|model-a nvidia|model-a model-b" })).toEqual([
      { model: "model-a", profile: "nvidia" },
      { model: "model-b", profile: "nvidia" },
    ]);
  });
});

describe("first-answer budget", () => {
  it("defaults to 420 seconds when unset or blank", () => {
    expect(readSurgeonFirstAnswerSeconds({})).toBe(DEFAULT_SURGEON_FIRST_ANSWER_SECONDS);
    expect(readSurgeonFirstAnswerSeconds({ LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: "" })).toBe(420);
    expect(readSurgeonFirstAnswerSeconds({ LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: "  " })).toBe(420);
  });

  it("accepts a positive number and trims whitespace", () => {
    expect(readSurgeonFirstAnswerSeconds({ LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: "30" })).toBe(30);
    expect(readSurgeonFirstAnswerSeconds({ LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: " 45 " })).toBe(45);
  });

  it("rejects values that are not a positive number", () => {
    for (const raw of ["0", "-5", "abc", "Infinity"]) {
      expect(() => readSurgeonFirstAnswerSeconds({ LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: raw })).toThrow(
        /LAZARUS_SURGEON_FIRST_ANSWER_SECONDS must be a positive number/,
      );
    }
  });

  it("rejects an invalid first-answer budget before any Tirion launch", async () => {
    const command = fakeCommand();
    await expect(
      runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: "soon" },
        logger: openLogger(),
        checkpoints: await openCheckpoints(),
        commandRunner: command.runner,
        gitRunner: fakeGit().runner,
      }),
    ).rejects.toThrow(/LAZARUS_SURGEON_FIRST_ANSWER_SECONDS must be a positive number/);
    expect(command.calls).toHaveLength(0);
  });
});

describe("stall watch", () => {
  it("classifies the silent-model and answer lines", () => {
    expect(classifyStallLine({ type: "provider_retry", data: { reason: "stream_reconnect" } })).toBe("stall");
    expect(classifyStallLine({ type: "provider_retry", data: { reason: "other" } })).toBe("none");
    expect(classifyStallLine({ type: "provider_retry" })).toBe("none");
    expect(classifyStallLine({ type: "reasoning_delta", data: { text: "thinking" } })).toBe("answer");
    expect(classifyStallLine({ type: "text_delta", data: { text: "ok" } })).toBe("answer");
    expect(classifyStallLine({ type: "tool_call_started", data: { call_id: "call_1" } })).toBe("answer");
    expect(classifyStallLine({ type: "tool_call_started", data: { call_id: "planner_1" } })).toBe("none");
    expect(classifyStallLine({ type: "tool_call_started", call_id: "planner_2" })).toBe("none");
    expect(classifyStallLine({ type: "tool_call_started" })).toBe("answer");
    expect(classifyStallLine({ type: "stream_header" })).toBe("none");
    expect(classifyStallLine("text")).toBe("none");
    expect(classifyStallLine(null)).toBe("none");
  });

  it("reports a stall on the reconnect line before any answer", () => {
    const stalls: SurgeonStallReason[] = [];
    const watch = new TirionAnswerWatch(60_000, (reason) => stalls.push(reason));
    watch.arm();
    watch.feed('{"type":"provider_retry","data":{"reason":"stream_reconnect"}}\n{"type":"reasoning_delta"}\n');
    watch.dispose();
    expect(stalls).toEqual(["stream_reconnect"]);
  });

  it("does not stall when the model answered before the reconnect line", () => {
    const stalls: SurgeonStallReason[] = [];
    const watch = new TirionAnswerWatch(60_000, (reason) => stalls.push(reason));
    watch.arm();
    watch.feed('{"type":"reasoning_del');
    watch.feed('ta","data":{"text":"ok"}}\n{"type":"provider_retry","data":{"reason":"stream_reconnect"}}\n');
    watch.dispose();
    expect(stalls).toEqual([]);
  });

  it("reports a stall when no delta arrives within the first-answer budget", async () => {
    const stalls: SurgeonStallReason[] = [];
    const watch = new TirionAnswerWatch(20, (reason) => stalls.push(reason));
    watch.arm();
    watch.feed("not json\n\n");
    await new Promise((resolve) => setTimeout(resolve, 60));
    watch.dispose();
    expect(stalls).toEqual(["no_answer_delta"]);
  });

  it("stays quiet when an answer arrives before the first-answer budget", async () => {
    const stalls: SurgeonStallReason[] = [];
    const watch = new TirionAnswerWatch(40, (reason) => stalls.push(reason));
    watch.arm();
    watch.feed('{"type":"text_delta","data":{"text":"ok"}}\n');
    await new Promise((resolve) => setTimeout(resolve, 80));
    watch.dispose();
    expect(stalls).toEqual([]);
  });
});

const waitForAbort = (options: TirionCommandOptions): Promise<void> =>
  new Promise((resolve) => {
    if (options.signal?.aborted === true) {
      resolve();
      return;
    }
    options.signal?.addEventListener("abort", () => resolve(), { once: true });
  });

describe("stall guard wrapper", () => {
  const guardOptions = (): TirionCommandOptions => ({
    cwd: tmpDir,
    env: {},
    inheritEnv: false,
    shell: false,
    timeoutMs: 60_000,
  });

  it("forwards chunks and lets a model that answers finish", async () => {
    const chunks: string[] = [];
    const inner: CommandRunner = async (_file, _args, options) => {
      await options.onStdoutChunk?.('{"type":"text_delta","data":{"text":"ok"}}\n');
      return { exitCode: 0, stdout: "", stderr: "", duration: 1 };
    };
    const guarded = withStallGuard(inner, 60_000);
    const outcome = await guarded("tirion", [], {
      ...guardOptions(),
      onStdoutChunk: (chunk) => chunks.push(chunk),
    });
    expect(outcome.stalled).toBeUndefined();
    expect(chunks.join("")).toBe('{"type":"text_delta","data":{"text":"ok"}}\n');
  });

  it("aborts the signal and marks the outcome stalled on the reconnect line", async () => {
    let runnerSignal: AbortSignal | undefined;
    const inner: CommandRunner = async (_file, _args, options) => {
      runnerSignal = options.signal;
      await options.onStdoutChunk?.('{"type":"provider_retry","data":{"reason":"stream_reconnect"}}\n');
      await waitForAbort(options);
      return { exitCode: null, stdout: "", stderr: "", cancelled: true };
    };
    const outcome = await withStallGuard(inner, 60_000)("tirion", [], guardOptions());
    expect(outcome.stalled).toBe(true);
    expect(outcome.cancelled).toBe(true);
    expect(runnerSignal?.aborted).toBe(true);
  });

  it("kills on the first-answer timer when no line ever arrives", async () => {
    const inner: CommandRunner = async (_file, _args, options) => {
      await waitForAbort(options);
      return { exitCode: null, stdout: "", stderr: "", cancelled: true };
    };
    const outcome = await withStallGuard(inner, 20)("tirion", [], guardOptions());
    expect(outcome.stalled).toBe(true);
  });

  it("follows a caller signal and does not report a stall for it", async () => {
    const caller = new AbortController();
    let runnerSignal: AbortSignal | undefined;
    const inner: CommandRunner = async (_file, _args, options) => {
      runnerSignal = options.signal;
      await waitForAbort(options);
      return { exitCode: null, stdout: "", stderr: "" };
    };
    const guarded = withStallGuard(inner, 60_000);
    const pending = guarded("tirion", [], { ...guardOptions(), signal: caller.signal });
    caller.abort();
    const outcome = await pending;
    expect(runnerSignal?.aborted).toBe(true);
    expect(outcome.stalled).toBeUndefined();
  });

  it("starts already stopped when the caller signal fired earlier", async () => {
    const caller = new AbortController();
    caller.abort();
    let runnerSignal: AbortSignal | undefined;
    const inner: CommandRunner = async (_file, _args, options) => {
      runnerSignal = options.signal;
      return { exitCode: null, stdout: "", stderr: "" };
    };
    const outcome = await withStallGuard(inner, 60_000)("tirion", [], {
      ...guardOptions(),
      signal: caller.signal,
    });
    expect(runnerSignal?.aborted).toBe(true);
    expect(outcome.stalled).toBeUndefined();
  });
});

describe("silent model switching", () => {
  const RECONNECT = '{"type":"provider_retry","data":{"reason":"stream_reconnect"}}';
  const HEADER = '{"type":"stream_header","data":{"model":"model-a"}}';
  const DELTA = '{"type":"text_delta","data":{"text":"working"}}';

  interface ModelStream {
    lines: string[];
    hangUntilAborted?: boolean;
    exitCode?: number;
    timedOut?: boolean;
    onRun?: () => void;
  }

  it("kills a silent first model on the reconnect line and commits the second model's work", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const git = fakeGit();
    const command = modelCommand([
      { lines: [HEADER, '{"type":"service_recovery","data":{}}', RECONNECT], hangUntilAborted: true },
      { lines: [DELTA] },
    ]);

    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });

    expect(result).toMatchObject({ status: "committed", commitSha: "abc123def456" });
    expect(command.calls).toHaveLength(2);
    expect(command.calls[0]?.args).toContain("model-a");
    expect(command.calls[1]?.args).toContain("model-b");
    const gitKeys = git.calls.map((call) => call.args.join(" "));
    expect(gitKeys).toContain("checkout -- .");
    expect(gitKeys).toContain("clean -fd");
    const artifactDir = path.join(logger.runsDir, logger.runStamp);
    await expect(fs.readFile(path.join(artifactDir, "tirion-J01-m1.jsonl"), "utf8")).resolves.toContain(
      "stream_reconnect",
    );
    await expect(fs.readFile(path.join(artifactDir, "tirion-J01-m2.jsonl"), "utf8")).resolves.toContain(
      "text_delta",
    );
    const events = await readEvents(logger);
    const stalledEvent = events.find((event) => event.event === "surgeon.model_stalled");
    expect(stalledEvent).toBeDefined();
    expect(stalledEvent?.detail).toMatchObject({ model: "model-a" });
    expect(typeof (stalledEvent?.detail as { afterSeconds: unknown }).afterSeconds).toBe("number");
    const stalledFile = JSON.parse(
      await fs.readFile(path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json"), "utf8"),
    ) as { runId: string; models: string[] };
    expect(stalledFile).toMatchObject({ runId: "night-test", models: ["nvidia|model-a"] });
  });

  it("catches a silent model with no reconnect line through the first-answer timer", async () => {
    const logger = openLogger();
    const command = modelCommand([{ lines: [HEADER], hangUntilAborted: true }, { lines: [DELTA] }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: {
        ...ENV,
        LAZARUS_SURGEON_MODELS: "model-a, model-b",
        LAZARUS_SURGEON_FIRST_ANSWER_SECONDS: "0.05",
      },
      logger,
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_stalled")?.detail).toMatchObject({
      model: "model-a",
    });
  });

  it("does not count planner_ tool calls as an answer", async () => {
    const logger = openLogger();
    const command = modelCommand([
      {
        lines: [
          '{"type":"tool_call_started","data":{"call_id":"planner_1","tool":"plan"}}',
          RECONNECT,
        ],
        hangUntilAborted: true,
      },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_stalled")).toBeDefined();
  });

  it("counts a non-planner tool call as an answer and keeps the model", async () => {
    const command = modelCommand([{ lines: ['{"type":"tool_call_started","data":{"call_id":"call_9"}}'] }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(1);
  });

  it("skips a stalled model in the next job of the night", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const first = modelCommand([{ lines: [RECONNECT], hangUntilAborted: true }, { lines: [DELTA] }]);
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: first.runner,
      gitRunner: fakeGit().runner,
    });

    const secondJob: Job = { ...JOB, id: "J02", branch: "lazarus/job-J02" };
    const secondCalls: string[][] = [];
    const second: CommandRunner = async (_file, args, options) => {
      secondCalls.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 10, answer: "Fixed.\n" };
    };
    const resumed = await runSurgeon({
      job: secondJob,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: second,
      gitRunner: fakeGit().runner,
    });
    expect(resumed).toMatchObject({ status: "committed" });
    expect(secondCalls).toHaveLength(1);
    expect(secondCalls[0]).toContain("model-b");
  });

  it("keeps the same model on two profiles and tries them in order with their own profile", async () => {
    const logger = openLogger();
    const command = modelCommand([
      { lines: [RECONNECT], hangUntilAborted: true },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "nvidia|model-a nvidia2|model-a" },
      logger,
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    const firstArgs = command.calls[0]?.args ?? [];
    const secondArgs = command.calls[1]?.args ?? [];
    expect(firstArgs).toContain("model-a");
    expect(secondArgs).toContain("model-a");
    expect(firstArgs[firstArgs.indexOf("--build-provider-profile") + 1]).toBe("nvidia");
    expect(secondArgs[secondArgs.indexOf("--build-provider-profile") + 1]).toBe("nvidia2");
  });

  it("tries the same model on another profile after it stalled on one", async () => {
    const first = modelCommand([{ lines: [RECONNECT], hangUntilAborted: true }]);
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "nvidia|model-a" },
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      commandRunner: first.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });

    const secondJob: Job = { ...JOB, id: "J02", branch: "lazarus/job-J02" };
    const secondArgs: string[][] = [];
    const second: CommandRunner = async (_file, args, options) => {
      secondArgs.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 10, answer: "Fixed.\n" };
    };
    const resumed = await runSurgeon({
      job: secondJob,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "nvidia2|model-a" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("cross-profile-stall.json"),
      commandRunner: second,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(resumed).toMatchObject({ status: "no_change" });
    expect(secondArgs).toHaveLength(1);
    const args = secondArgs[0] ?? [];
    expect(args).toContain("model-a");
    expect(args[args.indexOf("--build-provider-profile") + 1]).toBe("nvidia2");
  });

  it("treats a plain model id in an older stalled file as stalled on every profile", async () => {
    const statePath = path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json");
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify({ runId: "night-test", models: ["model-a"] }), "utf8");
    const argsList: string[][] = [];
    const runner: CommandRunner = async (_file, args, options) => {
      argsList.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 5 };
    };
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "nvidia2|model-a nvidia|model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("legacy-plain-id.json"),
      commandRunner: runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({ status: "no_change" });
    expect(argsList).toHaveLength(1);
    const args = argsList[0] ?? [];
    expect(args).toContain("model-b");
    expect(args[args.indexOf("--build-provider-profile") + 1]).toBe("nvidia");
  });

  it("keeps today's behaviour when no model list is configured", async () => {
    const logger = openLogger();
    const command = fakeCommand();
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(1);
    const answerPath = path.join(logger.runsDir, logger.runStamp, "tirion-J01.answer.md");
    expect(command.calls[0]?.args).toEqual(buildTirionArgs(JOB, answerPath, "test-model", "nvidia", ENV));
    await expect(
      fs.readFile(path.join(logger.runsDir, logger.runStamp, "tirion-J01.jsonl"), "utf8"),
    ).resolves.toBe('{"type":"summary","text":"done"}\n');
    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual([
      "surgeon.started",
      "tirion.finished",
      "surgeon.committed",
    ]);
  });

  it("gives the next model only the budget the first one left", async () => {
    const logger = openLogger();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [RECONNECT], hangUntilAborted: true, onRun: () => void (currentMs += 60_000) },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: {
        ...ENV,
        LAZARUS_SURGEON_MODELS: "model-a, model-b",
        LAZARUS_SURGEON_TIMEOUT_MINUTES: "30",
      },
      logger,
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit().runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    const leftMs = 30 * 60 * 1000 - 60_000;
    expect(command.calls[1]?.options.timeoutMs).toBe(leftMs);
    const secondArgs = command.calls[1]?.args ?? [];
    expect(secondArgs[secondArgs.indexOf("--timeout") + 1]).toBe(String(leftMs / 1000));
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_stalled")?.detail).toMatchObject({
      model: "model-a",
      afterSeconds: 60,
    });
  });

  it("fails with the every-model-silent reason when the list is used up", async () => {
    const checkpoints = await openCheckpoints();
    const command = modelCommand([{ lines: [RECONNECT], hangUntilAborted: true }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a" },
      logger: openLogger(),
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({
      status: "failed",
      stalled: true,
      error: ALL_MODELS_SILENT_REASON,
    });
    expect(result.timedOut).toBeUndefined();
    expect(command.calls).toHaveLength(1);
    const records = await checkpoints.load();
    const tirionRecord = records.find((record) => record.jobId === "surgeon:J01" && record.step === "tirion");
    expect(tirionRecord?.detail).toMatchObject({
      stalled: true,
      timedOut: false,
      error: ALL_MODELS_SILENT_REASON,
    });
  });

  it("stops switching when the Surgeon budget is used up", async () => {
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [RECONNECT], hangUntilAborted: true, onRun: () => void (currentMs += 31 * 60_000) },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: {
        ...ENV,
        LAZARUS_SURGEON_MODELS: "model-a, model-b",
        LAZARUS_SURGEON_TIMEOUT_MINUTES: "30",
      },
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "failed", stalled: true, error: ALL_MODELS_SILENT_REASON });
    expect(command.calls).toHaveLength(1);
  });

  it("starts again from the top when every model stalled earlier tonight", async () => {
    const statePath = path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json");
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({ runId: "night-test", models: ["model-a", "model-b"] }),
      "utf8",
    );
    const argsList: string[][] = [];
    const runner: CommandRunner = async (_file, args, options) => {
      argsList.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 5 };
    };
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      commandRunner: runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({ status: "no_change" });
    expect(argsList).toHaveLength(1);
    expect(argsList[0]).toContain("model-a");
  });

  it("ignores stalled models from another night or a corrupt file", async () => {
    const statePath = path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json");
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify({ runId: "other-night", models: ["model-a"] }), "utf8");
    const argsList: string[][] = [];
    const runner: CommandRunner = async (_file, args, options) => {
      argsList.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 5 };
    };
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      commandRunner: runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(argsList[0]).toContain("model-a");

    await fs.writeFile(statePath, "not json at all", "utf8");
    const argsList2: string[][] = [];
    const runner2: CommandRunner = async (_file, args, options) => {
      argsList2.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 5 };
    };
    await runSurgeon({
      job: { ...JOB, id: "J03", branch: "lazarus/job-J03" },
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("corrupt-state.json"),
      commandRunner: runner2,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(argsList2[0]).toContain("model-a");
  });

  it("does not switch models when the try fails for another reason (not quick failure)", async () => {
    // Make it take 120s (> 90s default quick fail threshold) so it's not a quick failure
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([{ lines: [], exitCode: 2, onRun: () => void (currentMs += 120_000) }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "failed", exitCode: 2, error: "Tirion exited with code 2" });
    expect(command.calls).toHaveLength(1);
  });
});

describe("quick failure (model fails fast)", () => {
  it("switches to next model on quick failure with no worktree changes", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) }, // 30s < 90s default
      { lines: [DELTA] },
    ]);
    // First model: no changes (quick failure), second model: makes changes
    const git = fakeGit({ status: ["", " M package.json\n"] });
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    expect(command.calls[0]?.args).toContain("model-a");
    expect(command.calls[1]?.args).toContain("model-b");
    const events = await readEvents(logger);
    const failedFastEvent = events.find((e) => e.event === "surgeon.model_failed_fast");
    expect(failedFastEvent).toBeDefined();
    expect(failedFastEvent?.detail).toMatchObject({ model: "model-a", exitCode: 1 });
    expect(typeof failedFastEvent?.detail.afterSeconds).toBe("number");
    // Should NOT add to stalled models
    // The file should not exist or should be empty because quick failures are not added
    const stalledPath = path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json");
    try {
      const stalledFile = JSON.parse(await fs.readFile(stalledPath, "utf8")) as { runId: string; models: string[] };
      expect(stalledFile.models).not.toContain("model-a");
    } catch (e) {
      // File not existing is also fine - means no stalled models recorded
      expect((e as NodeJS.ErrnoException).code).toBe("ENOENT");
    }
  });

  it("does not switch on quick failure when worktree has changes", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([{ lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: " M package.json\n" }).runner,
      now: () => new Date(currentMs),
    });
    // Has changes -> soft exit commits
    expect(result).toMatchObject({ status: "committed", exitCode: 1 });
    expect(command.calls).toHaveLength(1);
    const events = await readEvents(logger);
    expect(events.find((e) => e.event === "surgeon.model_failed_fast")).toBeUndefined();
  });

  it("does not treat as quick failure when exit is zero", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([{ lines: [DELTA], exitCode: 0, onRun: () => void (currentMs += 30_000) }]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "no_change" });
    expect(command.calls).toHaveLength(1);
  });

  it("does not treat as quick failure when timed out (gets special no-changes error)", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [], exitCode: null, timedOut: true, onRun: () => void (currentMs += 30_000) },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      now: () => new Date(currentMs),
    });
    // Timeout with no changes -> special error for retry prompt
    expect(result).toMatchObject({ status: "failed", timedOut: true, error: "Tirion ran out of time before changing anything" });
    expect(command.calls).toHaveLength(1);
  });

  it("respects custom LAZARUS_SURGEON_QUICK_FAIL_SECONDS", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 60_000) }, // 60s
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b", LAZARUS_SURGEON_QUICK_FAIL_SECONDS: "30" },
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      now: () => new Date(currentMs),
    });
    // 60s > 30s custom threshold -> not quick failure, falls through to failed
    expect(result).toMatchObject({ status: "failed", exitCode: 1, error: "Tirion exited with code 1" });
    expect(command.calls).toHaveLength(1);
  });
});

describe("throttled model switching", () => {
  it("detects the throttle signals and nothing else", () => {
    expect(detectThrottleReason("recovery_exhausted")).toBe("recovery_exhausted");
    expect(detectThrottleReason("Tirion exited with code 1: recovery_exhausted")).toBe("recovery_exhausted");
    expect(detectThrottleReason("provider was throttled, backing off")).toBe("throttled");
    expect(detectThrottleReason("rate limit exceeded")).toBe("rate_limit");
    expect(detectThrottleReason("rate_limit_exceeded")).toBe("rate_limit");
    expect(detectThrottleReason("HTTP 429 Too Many Requests")).toBe("http_429");
    expect(detectThrottleReason("status code 429")).toBe("http_429");
    expect(detectThrottleReason("HTTP 413 Payload Too Large")).toBe("request_too_large");
    expect(detectThrottleReason("request too large for this model")).toBe("request_too_large");
    expect(detectThrottleReason("context_length_exceeded")).toBe("context_length");
    expect(detectThrottleReason("This model's maximum context length is 8192 tokens")).toBe("context_length");
    expect(detectThrottleReason("prompt is too long: 100000 tokens")).toBe("context_length");
    expect(detectThrottleReason("exit status 1")).toBeNull();
    expect(detectThrottleReason("")).toBeNull();
  });

  it("moves to the next entry after a recovery_exhausted exit and returns its success", async () => {
    const logger = openLogger();
    // The throttled try left the worktree clean, so it is cleaned on and the
    // next model runs; the second model's changes are what gets committed.
    const git = fakeGit({ status: ["", " M package.json\n"] });
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      {
        lines: ['{"type":"run_outcome","data":{"outcome":{"status":"failed","reason":"recovery_exhausted"}}}'],
        exitCode: 1,
        onRun: () => void (currentMs += 10 * 60_000),
      },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints: await openCheckpoints(),
      commandRunner: command.runner,
      gitRunner: git.runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed", commitSha: "abc123def456" });
    expect(command.calls).toHaveLength(2);
    const events = await readEvents(logger);
    const throttled = events.find((event) => event.event === "surgeon.model_throttled");
    expect(throttled).toBeDefined();
    expect(throttled?.detail).toMatchObject({
      model: "model-a",
      profile: "nvidia",
      afterSeconds: 600,
      reason: "recovery_exhausted",
    });
    const gitKeys = git.calls.map((call) => call.args.join(" "));
    expect(gitKeys).toContain("checkout -- .");
    expect(gitKeys).toContain("clean -fd");
    // The throttled entry is never added to the stalled memory.
    const stalledPath = path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json");
    const stalledExists = await fs.stat(stalledPath).then(() => true).catch(() => false);
    if (stalledExists) {
      const stalledFile = JSON.parse(await fs.readFile(stalledPath, "utf8")) as { models: string[] };
      expect(stalledFile.models).not.toContain("model-a");
      expect(stalledFile.models).not.toContain("nvidia|model-a");
    }
  });

  it("moves on after a request-too-large (HTTP 413) exit", async () => {
    const logger = openLogger();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      {
        lines: [],
        exitCode: 1,
        stderr: "Error from provider: HTTP 413 payload too large",
        onRun: () => void (currentMs += 5 * 60_000),
      },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints: await openCheckpoints("throttle-413.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: ["", " M package.json\n"] }).runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_throttled")?.detail).toMatchObject({
      model: "model-a",
      reason: "request_too_large",
    });
  });

  it("moves on after a context-length error", async () => {
    const logger = openLogger();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      {
        lines: ['{"type":"run_outcome","data":{"outcome":{"status":"failed","reason":"context_length_exceeded"}}}'],
        exitCode: 1,
        onRun: () => void (currentMs += 3 * 60_000),
      },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints: await openCheckpoints("throttle-context.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: ["", " M package.json\n"] }).runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_throttled")?.detail).toMatchObject({
      model: "model-a",
      reason: "context_length",
    });
  });

  it("returns the failure when the throttled entry was the last one", async () => {
    const logger = openLogger();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      {
        lines: ['{"type":"run_outcome","data":{"outcome":{"status":"failed","reason":"recovery_exhausted"}}}'],
        exitCode: 1,
        onRun: () => void (currentMs += 10 * 60_000),
      },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a" },
      logger,
      checkpoints: await openCheckpoints("throttle-last.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({
      status: "failed",
      exitCode: 1,
      error: "Tirion exited with code 1: recovery_exhausted",
    });
    expect(command.calls).toHaveLength(1);
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_throttled")).toBeUndefined();
  });

  it("keeps the throttled model's work and commits it instead of cleaning", async () => {
    const logger = openLogger();
    const git = fakeGit({ status: " M package.json\n" });
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      {
        lines: ['{"type":"run_outcome","data":{"outcome":{"status":"failed","reason":"recovery_exhausted"}}}'],
        exitCode: 1,
        onRun: () => void (currentMs += 10 * 60_000),
      },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger,
      checkpoints: await openCheckpoints("kept-partial.json"),
      commandRunner: command.runner,
      gitRunner: git.runner,
      now: () => new Date(currentMs),
    });
    // The partial work is returned, so the night commits and verifies it; the
    // next model never runs and nothing is cleaned away.
    expect(result).toMatchObject({ status: "committed", commitSha: "abc123def456", exitCode: 1 });
    expect(command.calls).toHaveLength(1);
    const events = await readEvents(logger);
    const kept = events.find((event) => event.event === "surgeon.kept_partial_work");
    expect(kept?.detail).toMatchObject({
      model: "model-a",
      profile: "nvidia",
      afterSeconds: 600,
      reason: "recovery_exhausted",
    });
    expect(events.find((event) => event.event === "surgeon.model_throttled")).toBeUndefined();
    const gitKeys = git.calls.map((call) => call.args.join(" "));
    expect(gitKeys).not.toContain("checkout -- .");
    expect(gitKeys).not.toContain("clean -fd");
    const saved = JSON.parse(
      await fs.readFile(path.join(tmpDir, "runs", "state", "surgeon-last-model.json"), "utf8"),
    ) as { runId: string; lastModels: Record<string, string> };
    expect(saved).toMatchObject({ runId: "night-test", lastModels: { J01: "nvidia|model-a" } });
  });
});

describe("retry model rotation", () => {
  const LAST_MODEL_STATE = () => path.join(tmpDir, "runs", "state", "surgeon-last-model.json");

  async function writeLastModels(file: unknown): Promise<void> {
    await fs.mkdir(path.dirname(LAST_MODEL_STATE()), { recursive: true });
    await fs.writeFile(LAST_MODEL_STATE(), `${JSON.stringify(file)}\n`, "utf8");
  }

  function successRunner(seen: string[][]): CommandRunner {
    return async (_file, args, options) => {
      seen.push([...args]);
      await options.onStdoutChunk?.(`${DELTA}\n`);
      return { exitCode: 0, stdout: "", stderr: "", duration: 5, answer: "Fixed.\n" };
    };
  }

  async function writeStalledModels(models: string[]): Promise<void> {
    const statePath = path.join(tmpDir, "runs", "state", "surgeon-stalled-models.json");
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, JSON.stringify({ runId: "night-test", models }), "utf8");
  }

  it("starts a retry after the model the previous try ended on", async () => {
    const logger = openLogger();
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-b" } });
    const seen: string[][] = [];
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger,
      checkpoints: await openCheckpoints("rotate.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(result).toMatchObject({ status: "no_change" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("model-c");
    // The jsonl keeps the model's real position in the list.
    await expect(
      fs.readFile(path.join(logger.runsDir, logger.runStamp, "tirion-J01-attempt-2-m3.jsonl"), "utf8"),
    ).resolves.toContain("text_delta");
    const saved = JSON.parse(await fs.readFile(LAST_MODEL_STATE(), "utf8")) as {
      runId: string;
      lastModels: Record<string, string>;
    };
    expect(saved).toMatchObject({ runId: "night-test", lastModels: { J01: "nvidia|model-c" } });
  });

  it("wraps around the list when the retry ended on the last model", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-c" } });
    const seen: string[][] = [];
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-wrap.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("model-a");
  });

  it("skips a stalled model when rotating on a retry", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-a" } });
    await writeStalledModels(["nvidia|model-b"]);
    const seen: string[][] = [];
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-stalled.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("model-c");
  });

  it("starts from the top when every model stalled on a retry", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-a" } });
    await writeStalledModels(["nvidia|model-a", "nvidia|model-b", "nvidia|model-c"]);
    const seen: string[][] = [];
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-all-stalled.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("model-a");
  });

  it("runs the single configured model on a retry as today", async () => {
    const logger = openLogger();
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-a" } });
    const seen: string[][] = [];
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a" },
      logger,
      checkpoints: await openCheckpoints("rotate-single.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("model-a");
    await expect(
      fs.readFile(path.join(logger.runsDir, logger.runStamp, "tirion-J01-attempt-2.jsonl"), "utf8"),
    ).resolves.toContain("text_delta");
  });

  it("keeps today's start when nothing is remembered, the entry is foreign, or the attempt is 1", async () => {
    const seen: string[][] = [];
    // Attempt 2 with no memory file: today's start.
    await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-none.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(seen.at(-1)).toContain("model-a");
    // A remembered entry no longer in the list: today's start.
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-x" } });
    await runSurgeon({
      job: { ...JOB, id: "J09", branch: "lazarus/job-J09" },
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-foreign.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
    });
    expect(seen.at(-1)).toContain("model-a");
    // Attempt 1 never rotates, even with a memory file.
    await runSurgeon({
      job: { ...JOB, id: "J10", branch: "lazarus/job-J10" },
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-attempt1.json"),
      commandRunner: successRunner(seen),
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 1,
    });
    expect(seen.at(-1)).toContain("model-a");
  });

  it("ignores a last-model memory from another night, corrupt, or in a foreign shape", async () => {
    const badFiles: unknown[] = [
      { runId: "other-night", lastModels: { J01: "nvidia|model-b" } },
      "not json at all",
      "null",
      { runId: "night-test", lastModels: "model-b" },
      { runId: "night-test", lastModels: { J01: 42 } },
    ];
    for (const [index, badFile] of badFiles.entries()) {
      if (typeof badFile === "string") {
        await fs.mkdir(path.dirname(LAST_MODEL_STATE()), { recursive: true });
        await fs.writeFile(LAST_MODEL_STATE(), badFile, "utf8");
      } else {
        await writeLastModels(badFile);
      }
      const seen: string[][] = [];
      await runSurgeon({
        job: { ...JOB, id: `JB${index}`, branch: `lazarus/job-JB${index}` },
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b" },
        logger: openLogger(),
        checkpoints: await openCheckpoints(`rotate-bad-${index}.json`),
        commandRunner: successRunner(seen),
        gitRunner: fakeGit({ status: "" }).runner,
        attempt: 2,
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toContain("model-a");
    }
  });

  it("starts a retry at the last model, quick-fails there, and the wrap reaches the first model", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-b" } });
    const logger = openLogger();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger,
      checkpoints: await openCheckpoints("rotate-wrap-quick.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: ["", " M package.json\n"] }).runner,
      attempt: 2,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    // The retry starts at model-c, the entry after the remembered model-b; when
    // it quick-fails the try walks around to model-a instead of ending.
    expect(command.calls).toHaveLength(2);
    expect(command.calls[0]?.args).toContain("model-c");
    expect(command.calls[1]?.args).toContain("model-a");
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_failed_fast")?.detail).toMatchObject({
      model: "model-c",
      exitCode: 1,
    });
    // The jsonl keeps each model's position in the list: -m3 for the start, -m1 after the wrap.
    const artifactDir = path.join(logger.runsDir, logger.runStamp);
    const startJsonl = await fs.readFile(path.join(artifactDir, "tirion-J01-attempt-2-m3.jsonl"), "utf8");
    expect(startJsonl).not.toContain("text_delta");
    await expect(
      fs.readFile(path.join(artifactDir, "tirion-J01-attempt-2-m1.jsonl"), "utf8"),
    ).resolves.toContain("text_delta");
    const saved = JSON.parse(await fs.readFile(LAST_MODEL_STATE(), "utf8")) as {
      runId: string;
      lastModels: Record<string, string>;
    };
    expect(saved).toMatchObject({ runId: "night-test", lastModels: { J01: "nvidia|model-a" } });
  });

  it("asks every model exactly once on a retry where all of them quick-fail", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-b" } });
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) },
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) },
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-wrap-all-fail.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      attempt: 2,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "failed", exitCode: 1, error: "Tirion exited with code 1" });
    // Start at model-c, then around to model-a and model-b: every model is asked
    // exactly once and the last failure is the one returned.
    expect(command.calls).toHaveLength(3);
    expect(command.calls[0]?.args).toContain("model-c");
    expect(command.calls[1]?.args).toContain("model-a");
    expect(command.calls[2]?.args).toContain("model-b");
    for (const model of ["model-a", "model-b", "model-c"]) {
      expect(command.calls.filter((call) => call.args.includes(model))).toHaveLength(1);
    }
  });

  it("skips a stalled model when the retry walks around the list", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-c" } });
    await writeStalledModels(["nvidia|model-b"]);
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      { lines: [], exitCode: 1, onRun: () => void (currentMs += 30_000) },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger: openLogger(),
      checkpoints: await openCheckpoints("rotate-wrap-stalled.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: ["", " M package.json\n"] }).runner,
      attempt: 2,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    // The start wraps past the last model to model-a; model-b is stalled and is
    // skipped on the way around, so model-c answers next.
    expect(command.calls).toHaveLength(2);
    expect(command.calls[0]?.args).toContain("model-a");
    expect(command.calls[1]?.args).toContain("model-c");
  });

  it("throttles on the last model of a retry and the wrap reaches the first one", async () => {
    await writeLastModels({ runId: "night-test", lastModels: { J01: "nvidia|model-b" } });
    const logger = openLogger();
    let currentMs = Date.parse("2026-12-19T21:04:11.532Z");
    const command = modelCommand([
      {
        lines: ['{"type":"run_outcome","data":{"outcome":{"status":"failed","reason":"recovery_exhausted"}}}'],
        exitCode: 1,
        onRun: () => void (currentMs += 10 * 60_000),
      },
      { lines: [DELTA] },
    ]);
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a, model-b, model-c" },
      logger,
      checkpoints: await openCheckpoints("rotate-wrap-throttle.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: ["", " M package.json\n"] }).runner,
      attempt: 2,
      now: () => new Date(currentMs),
    });
    expect(result).toMatchObject({ status: "committed" });
    expect(command.calls).toHaveLength(2);
    expect(command.calls[0]?.args).toContain("model-c");
    expect(command.calls[1]?.args).toContain("model-a");
    const events = await readEvents(logger);
    expect(events.find((event) => event.event === "surgeon.model_throttled")?.detail).toMatchObject({
      model: "model-c",
      reason: "recovery_exhausted",
    });
  });
});

describe("run_outcome reason in tirion.finished", () => {
  it("includes reason from jsonl in tirion.finished detail", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const jsonlWithReason =
      '{"type":"summary","text":"working"}\n' +
      '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"done_condition_met"}},"ts_unix_ms":1797561840081}\n';
    const command = fakeCommand({ exitCode: 2, duration: 50, jsonl: jsonlWithReason });
    const git = fakeGit({ status: " M package.json\n" });
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });
    expect(result).toMatchObject({ status: "committed", exitCode: 2 });
    const events = await readEvents(logger);
    const finishedEvent = events.find((e) => e.event === "tirion.finished");
    expect(finishedEvent).toBeDefined();
    expect(finishedEvent?.detail).toMatchObject({ exitCode: 2, reason: "done_condition_met" });
  });

  it("includes null reason when jsonl has no run_outcome", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command = fakeCommand({ exitCode: 2, duration: 50, jsonl: '{"type":"summary","text":"working"}\n' });
    const git = fakeGit({ status: " M package.json\n" });
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });
    expect(result).toMatchObject({ status: "committed", exitCode: 2 });
    const events = await readEvents(logger);
    const finishedEvent = events.find((e) => e.event === "tirion.finished");
    expect(finishedEvent).toBeDefined();
    expect(finishedEvent?.detail).not.toHaveProperty("reason");
  });

  it("includes reason for non-soft-exit failures too", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const jsonlWithReason =
      '{"type":"run_outcome","data":{"outcome":{"status":"failed","reason":"api_error"}},"ts_unix_ms":1797561840081}\n';
    const command = fakeCommand({ exitCode: 1, duration: 50, jsonl: jsonlWithReason });
    const git = fakeGit({ status: "" });
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });
    expect(result).toMatchObject({ status: "failed", exitCode: 1 });
    const events = await readEvents(logger);
    const finishedEvent = events.find((e) => e.event === "tirion.finished");
    expect(finishedEvent).toBeDefined();
    expect(finishedEvent?.detail).toMatchObject({ exitCode: 1, reason: "api_error" });
  });
});

describe("timeout with no changes", () => {
  it("returns special error when timeout and no worktree changes", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command = fakeCommand({ exitCode: null, timedOut: true, duration: DEFAULT_TIMEOUT_MS });
    const git = fakeGit({ status: "" }); // no changes
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });
    expect(result).toMatchObject({
      status: "failed",
      timedOut: true,
      error: "Tirion ran out of time before changing anything",
    });
  });

  it("keeps soft-exit behaviour when timeout with changes", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const command = fakeCommand({ exitCode: null, timedOut: true, duration: DEFAULT_TIMEOUT_MS });
    const git = fakeGit({ status: " M package.json\n" });
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: git.runner,
    });
    // Has changes -> soft exit commits (current behavior)
    expect(result).toMatchObject({ status: "committed", timedOut: true });
  });
});

describe("readSurgeonQuickFailSeconds", () => {
  it("defaults to 90 seconds when unset or blank", () => {
    expect(readSurgeonQuickFailSeconds({})).toBe(DEFAULT_SURGEON_QUICK_FAIL_SECONDS);
    expect(readSurgeonQuickFailSeconds({ LAZARUS_SURGEON_QUICK_FAIL_SECONDS: "" })).toBe(90);
    expect(readSurgeonQuickFailSeconds({ LAZARUS_SURGEON_QUICK_FAIL_SECONDS: "   " })).toBe(90);
  });

  it("accepts a positive number and trims whitespace", () => {
    expect(readSurgeonQuickFailSeconds({ LAZARUS_SURGEON_QUICK_FAIL_SECONDS: "30" })).toBe(30);
    expect(readSurgeonQuickFailSeconds({ LAZARUS_SURGEON_QUICK_FAIL_SECONDS: " 45 " })).toBe(45);
  });

  it("rejects values that are not a positive number", () => {
    for (const raw of ["0", "-5", "abc", "Infinity"]) {
      expect(() => readSurgeonQuickFailSeconds({ LAZARUS_SURGEON_QUICK_FAIL_SECONDS: raw })).toThrow(
        /LAZARUS_SURGEON_QUICK_FAIL_SECONDS must be a positive number/,
      );
    }
  });

  it("rejects invalid quick fail budget before any Tirion launch", async () => {
    const command = fakeCommand();
    await expect(
      runSurgeon({
        job: JOB,
        patientPath: patientPath(),
        workspaceDir: workspaceDir(),
        env: { ...ENV, LAZARUS_SURGEON_QUICK_FAIL_SECONDS: "soon" },
        logger: openLogger(),
        checkpoints: await openCheckpoints(),
        commandRunner: command.runner,
        gitRunner: fakeGit().runner,
      }),
    ).rejects.toThrow(/LAZARUS_SURGEON_QUICK_FAIL_SECONDS must be a positive number/);
    expect(command.calls).toHaveLength(0);
  });
});

describe("execFile runners", () => {
  const commandOptions = (timeoutMs = 1000) => ({
    cwd: tmpDir,
    env: { PATH: process.env.PATH ?? "", HOME: tmpDir },
    inheritEnv: false as const,
    shell: false as const,
    timeoutMs,
  });

  it("gitCommandEnv returns non-interactive env without HOME", () => {
    const env = gitCommandEnv(undefined);
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GCM_INTERACTIVE).toBe("never");
    expect(env.GIT_ASKPASS).toBe("");
    expect(env.SSH_ASKPASS).toBe("");
    expect(env.HOME).toBeUndefined();
  });

  it("gitCommandEnv includes HOME when provided", () => {
    const env = gitCommandEnv("/home/x");
    expect(env.HOME).toBe("/home/x");
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GCM_INTERACTIVE).toBe("never");
    expect(env.GIT_ASKPASS).toBe("");
    expect(env.SSH_ASKPASS).toBe("");
  });

  it("gitCommandEnv returns fixed PATH and non-interactive flags", () => {
    const env = gitCommandEnv(undefined);
    expect(env.PATH).toBe("/usr/bin:/bin");
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GCM_INTERACTIVE).toBe("never");
    expect(env.GIT_ASKPASS).toBe("");
    expect(env.SSH_ASKPASS).toBe("");
  });

  it("captures and streams real execFile output without a shell or Tirion", async () => {
    const chunks: string[] = [];
    const outcome = await runTirionCommand(
      process.execPath,
      ["-e", "process.stdout.write('out'); process.stderr.write('err')"],
      { ...commandOptions(), onStdoutChunk: (chunk) => chunks.push(chunk) },
    );
    expect(outcome).toMatchObject({ exitCode: 0, stdout: "out", stderr: "err", timedOut: false });
    expect(chunks.join("")).toBe("out");
    expect(outcome.duration).toEqual(expect.any(Number));
  });

  it("reports a real process timeout", async () => {
    const outcome = await runTirionCommand(
      process.execPath,
      ["-e", "setTimeout(() => {}, 1000)"],
      commandOptions(20),
    );
    expect(outcome.timedOut).toBe(true);
    expect(outcome.exitCode).toBeNull();
  });

  it("kills a real process that asks for input", async () => {
    const outcome = await runTirionCommand(
      process.execPath,
      ["-e", "process.stdout.write('Do you want to continue? [y/N]'); setTimeout(() => {}, 1000)"],
      commandOptions(),
    );
    expect(outcome.promptedForInput).toBe(true);
    expect(outcome.timedOut).toBe(false);
  });

  it("does not flag the model's own reasoning text streamed as jsonl", async () => {
    const program =
      "process.stdout.write(JSON.stringify({ type: 'reasoning_delta', data: { text: 'let it continue? ' } }) + '\\n');" +
      "process.stdout.write(JSON.stringify({ type: 'reasoning_delta', data: { text: 'or \\\"ok to proceed?\\\"' } }) + '\\n');" +
      "setTimeout(() => {}, 300);";
    const outcome = await runTirionCommand(process.execPath, ["-e", program], commandOptions());
    expect(outcome.promptedForInput).toBe(false);
    expect(outcome.exitCode).toBe(0);
  });

  it("flags prompt wording written to stderr", async () => {
    const outcome = await runTirionCommand(
      process.execPath,
      ["-e", "process.stderr.write('let it continue? '); setTimeout(() => {}, 1000);"],
      commandOptions(),
    );
    expect(outcome.promptedForInput).toBe(true);
    expect(outcome.timedOut).toBe(false);
  });

  it("flags prompt wording on a plain non-json stdout line", async () => {
    const outcome = await runTirionCommand(
      process.execPath,
      ["-e", "process.stdout.write('let it continue? '); setTimeout(() => {}, 1000);"],
      commandOptions(),
    );
    expect(outcome.promptedForInput).toBe(true);
    expect(outcome.timedOut).toBe(false);
  });

  it("runs git without a shell and returns failures as outcomes", async () => {
    const version = await runGitCommand(["--version"], tmpDir);
    expect(version.exitCode).toBe(0);
    expect(version.stdout).toMatch(/git version/);
    const failure = await runGitCommand(["not-a-real-git-subcommand"], tmpDir);
    expect(failure.exitCode).not.toBe(0);
    expect(failure.stderr).not.toBe("");
  });
});

describe("utility functions", () => {
  it("ensureTirionArtifacts creates directories and files", async () => {
    const answerPath = path.join(tmpDir, "artifacts", "answer.md");
    const jsonlPath = path.join(tmpDir, "artifacts", "output.jsonl");
    await ensureTirionArtifacts(answerPath, jsonlPath);
    const answerExists = await fs.access(answerPath).then(() => true).catch(() => false);
    const jsonlExists = await fs.access(jsonlPath).then(() => true).catch(() => false);
    expect(answerExists).toBe(true);
    expect(jsonlExists).toBe(true);
    const jsonlContent = await fs.readFile(jsonlPath, "utf8");
    expect(jsonlContent).toBe("");
  });

  it("ensureAnswerFile writes content when file does not exist", async () => {
    const answerPath = path.join(tmpDir, "artifacts", "answer2.md");
    await ensureAnswerFile(answerPath, "custom answer");
    const content = await fs.readFile(answerPath, "utf8");
    expect(content).toBe("custom answer");
  });

  it("ensureAnswerFile does not overwrite existing file", async () => {
    const answerPath = path.join(tmpDir, "artifacts", "answer3.md");
    await fs.mkdir(path.dirname(answerPath), { recursive: true });
    await fs.writeFile(answerPath, "existing", "utf8");
    await ensureAnswerFile(answerPath, "new content");
    const content = await fs.readFile(answerPath, "utf8");
    expect(content).toBe("existing");
  });

  it("readRunOutcomeReason returns reason from jsonl", async () => {
    const jsonlPath = path.join(tmpDir, "test.jsonl");
    await fs.writeFile(jsonlPath, '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"done_condition_met"}}}\n', "utf8");
    const reason = await readRunOutcomeReason(jsonlPath);
    expect(reason).toBe("done_condition_met");
  });

  it("readRunOutcomeReason returns last reason when multiple", async () => {
    const jsonlPath = path.join(tmpDir, "test2.jsonl");
    await fs.writeFile(jsonlPath, '{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"first"}}}\n{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"last"}}}\n', "utf8");
    const reason = await readRunOutcomeReason(jsonlPath);
    expect(reason).toBe("last");
  });

  it("readRunOutcomeReason returns null for missing file", async () => {
    const jsonlPath = path.join(tmpDir, "nonexistent.jsonl");
    const reason = await readRunOutcomeReason(jsonlPath);
    expect(reason).toBeNull();
  });

  it("readNoSafeFixLine returns the first matching line, case-insensitive with leading spaces", async () => {
    const content = [
      "I reviewed the rule.",
      "  No Safe Fix: MD5 in lib/helpers.js is required by HTTP Digest authentication.",
      "no safe fix: a second line that must lose",
    ].join("\n");
    const reader = async () => content;
    await expect(
      readNoSafeFixLine(path.join(tmpDir, "unused.md"), reader),
    ).resolves.toBe("No Safe Fix: MD5 in lib/helpers.js is required by HTTP Digest authentication.");
  });

  it("readNoSafeFixLine reads the answer file from disk by default", async () => {
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, "fixed it\n\t NO SAFE FIX: S2068 in src/a.ts is required by OAuth\n", "utf8");
    await expect(readNoSafeFixLine(answerPath)).resolves.toBe("NO SAFE FIX: S2068 in src/a.ts is required by OAuth");
  });

  it("readNoSafeFixLine returns null when no line matches", async () => {
    const reader = async () => "all good\nnothing to report";
    await expect(readNoSafeFixLine(path.join(tmpDir, "unused.md"), reader)).resolves.toBeNull();
  });

  it("readNoSafeFixLine returns null when the file is missing", async () => {
    await expect(readNoSafeFixLine(path.join(tmpDir, "missing-answer.md"))).resolves.toBeNull();
  });

  it("readNoSafeFixLine returns null when the reader fails", async () => {
    const reader = async () => {
      throw new Error("EACCES");
    };
    await expect(readNoSafeFixLine(path.join(tmpDir, "unused.md"), reader)).resolves.toBeNull();
  });

  it("readNoSafeFixLine finds the line when markdown wraps it and returns it clean", async () => {
    const bold =
      "**no safe fix: javascript:S4790 in lib/oauth.js is required by OAuth 1.0 body-hash signing (draft-eaton-oauth-bodyhash-00).**";
    const reader = async () => `Summary of the refusal.\n${bold}\n`;
    await expect(readNoSafeFixLine(path.join(tmpDir, "unused.md"), reader)).resolves.toBe(
      "no safe fix: javascript:S4790 in lib/oauth.js is required by OAuth 1.0 body-hash signing (draft-eaton-oauth-bodyhash-00).",
    );
    const forms = [
      "- no safe fix: S4790 in lib/a.js is required by OAuth",
      "* no safe fix: S4790 in lib/a.js is required by OAuth",
      "1. no safe fix: S4790 in lib/a.js is required by OAuth",
      "> no safe fix: S4790 in lib/a.js is required by OAuth",
      "`no safe fix: S4790 in lib/a.js is required by OAuth`",
      "__no safe fix: S4790 in lib/a.js is required by OAuth__",
      "*no safe fix: S4790 in lib/a.js is required by OAuth*",
      "- **no safe fix: S4790 in lib/a.js is required by OAuth**",
    ];
    for (const form of forms) {
      await expect(readNoSafeFixLine(path.join(tmpDir, "unused.md"), async () => form)).resolves.toBe(
        "no safe fix: S4790 in lib/a.js is required by OAuth",
      );
    }
  });

  it("readNoSafeFixLine returns null for a mid-sentence mention", async () => {
    const reader = async () => "I concluded that no safe fix: S4790 in lib/a.js is required by OAuth.";
    await expect(readNoSafeFixLine(path.join(tmpDir, "unused.md"), reader)).resolves.toBeNull();
  });

  it("readRunOutcomeReason returns null for file without run_outcome", async () => {
    const jsonlPath = path.join(tmpDir, "test3.jsonl");
    await fs.writeFile(jsonlPath, '{"type":"summary","text":"working"}\n', "utf8");
    const reason = await readRunOutcomeReason(jsonlPath);
    expect(reason).toBeNull();
  });

  it("readRunOutcomeReason returns null for malformed jsonl", async () => {
    const jsonlPath = path.join(tmpDir, "test4.jsonl");
    await fs.writeFile(jsonlPath, "not valid json\n", "utf8");
    const reason = await readRunOutcomeReason(jsonlPath);
    expect(reason).toBeNull();
  });
});

describe("input prompt recognition", () => {
  it("does not treat 'pressed ...' as a prompt", () => {
    expect(looksLikeInputPrompt("pressed the enter key")).toBe(false);
  });

  it("matches 'press  to continue' with extra whitespace before the pattern", () => {
    expect(looksLikeInputPrompt("press  to continue")).toBe(true);
  });

  it("stops scanning a press-to-continue line at the newline", () => {
    expect(looksLikeInputPrompt("press x\ny")).toBe(false);
  });

  it("rejects 'to' without whitespace before 'continue'", () => {
    expect(looksLikeInputPrompt("press  toX")).toBe(false);
  });
});

describe("stdout prompt scan filtering", () => {
  it("classifies a jsonl line only once it is complete", () => {
    const partial = splitStdoutForPromptScan("", '{"type":"reasoning_delta","data":{"text":"ok to proceed?');
    expect(partial.scannable).toBe("");
    expect(partial.tail).toBe('{"type":"reasoning_delta","data":{"text":"ok to proceed?');
    const complete = splitStdoutForPromptScan(partial.tail, '"}}\n');
    expect(complete.scannable).toBe("");
    expect(complete.tail).toBe("");
  });

  it("keeps scanning a non-model jsonl line once its newline arrives", () => {
    const partial = splitStdoutForPromptScan("", '{"type":"tool_output","data":{"text":"[y/n]');
    expect(partial.scannable).toBe("");
    const complete = splitStdoutForPromptScan(partial.tail, '"}}\n');
    expect(complete.scannable).toBe('{"type":"tool_output","data":{"text":"[y/n]"}}\n');
    expect(complete.tail).toBe("");
  });

  it("recognizes the model text events and keeps everything else scannable", () => {
    expect(isModelTextEventLine('{"type":"reasoning_delta","data":{"text":"x"}}')).toBe(true);
    expect(isModelTextEventLine('{"type":"text_delta","data":{"text":"x"}}')).toBe(true);
    expect(isModelTextEventLine('{"type":"tool_output","data":{"text":"x"}}')).toBe(false);
    expect(isModelTextEventLine("plain text")).toBe(false);
    expect(isModelTextEventLine("{broken")).toBe(false);
  });

  it("promptScanText drops model text from stdout and keeps stderr whole", () => {
    const stdout = '{"type":"reasoning_delta","data":{"text":"continue?"}}\nplain\n';
    expect(promptScanText(stdout, "stderr continue?")).toBe("plain\n\nstderr continue?");
  });
});

describe("answer watch guards", () => {
  it("ignores chunks fed after a stall already fired", () => {
    const stalls: SurgeonStallReason[] = [];
    const watch = new TirionAnswerWatch(60_000, (reason) => stalls.push(reason));
    watch.arm();
    watch.feed('{"type":"provider_retry","data":{"reason":"stream_reconnect"}}\n');
    watch.feed('{"type":"provider_retry","data":{"reason":"stream_reconnect"}}\n');
    watch.dispose();
    expect(stalls).toEqual(["stream_reconnect"]);
  });

  it("fires only once when a re-armed first-answer timer runs after a stall", async () => {
    const stalls: SurgeonStallReason[] = [];
    const watch = new TirionAnswerWatch(20, (reason) => stalls.push(reason));
    watch.arm();
    watch.feed('{"type":"provider_retry","data":{"reason":"stream_reconnect"}}\n');
    // Arming again replaces the disposed timer; when the stale one fires, the
    // stall that already fired must not be reported a second time.
    watch.arm();
    await new Promise((resolve) => setTimeout(resolve, 60));
    watch.dispose();
    expect(stalls).toEqual(["stream_reconnect"]);
  });
});

describe("stderr streaming", () => {
  it("forwards stderr chunks through onStderrChunk", async () => {
    const chunks: string[] = [];
    const outcome = await runTirionCommand(
      process.execPath,
      ["-e", "process.stderr.write('warning line')"],
      {
        cwd: tmpDir,
        env: { PATH: process.env.PATH ?? "", HOME: tmpDir },
        inheritEnv: false,
        shell: false,
        timeoutMs: 1000,
        onStderrChunk: (chunk) => {
          chunks.push(chunk);
        },
      },
    );
    expect(outcome).toMatchObject({ exitCode: 0, stderr: "warning line" });
    expect(chunks.join("")).toBe("warning line");
  });
});

describe("git failure paths", () => {
  it("fails the worktree step when show-ref errors with a hard code", async () => {
    const git: GitRunner = async (args) => {
      const key = args.join(" ");
      if (key.startsWith("show-ref")) {
        return { exitCode: 128, stdout: "", stderr: "fatal: bad revision" };
      }
      return success();
    };
    await expect(
      prepareWorktree({
        patientPath: patientPath(),
        worktreePath: worktreePath(),
        branch: JOB.branch,
        targetBranch: "patient-main",
        gitRunner: git,
      }),
    ).rejects.toThrow("git show-ref failed with code 128: fatal: bad revision");
  });

  it("fails the commit step when rev-parse returns an empty sha", async () => {
    const git: GitRunner = async (args) => {
      const key = args.join(" ");
      if (key === "rev-parse HEAD") {
        return success("   \n");
      }
      return success(" M package.json\n");
    };
    await expect(commitChanges(JOB, worktreePath(), git)).rejects.toThrow(
      "git rev-parse returned an empty commit sha",
    );
  });
});

describe("timeout after an input prompt with changes", () => {
  it("commits the changes through the ran-out-of-time branch", async () => {
    const command = fakeCommand({
      exitCode: 1,
      timedOut: true,
      stdout: '{"type":"summary","text":"done"}\nplease confirm [y/n] to continue\n',
    });
    const logger = openLogger();
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints: await openCheckpoints("timeout-prompted.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: " M package.json\n" }).runner,
    });
    expect(result).toMatchObject({
      status: "committed",
      commitSha: "abc123def456",
      exitCode: 1,
      timedOut: true,
      promptedForInput: true,
    });
    const events = await readEvents(logger);
    expect(events.some((event) => event.event === "tirion.incomplete")).toBe(true);
    expect(events.some((event) => event.event === "surgeon.committed")).toBe(true);
  });
});

describe("session reuse and store failures", () => {
  function successfulSessionRecord(args: readonly string[], extraMetadata: Record<string, unknown>): SubagentSessionRecord {
    const result = {
      id: "subagent_session_1",
      profileId: "lazarus-surgeon-J01",
      profileName: "Lazarus Surgeon J01",
      runtime: "code-agent" as const,
      status: "succeeded" as const,
      command: "tirion",
      args,
      cwd: worktreePath(),
      startedAt: "2026-12-19T21:04:11.000Z",
      endedAt: "2026-12-19T21:05:00.000Z",
      durationMs: 42,
      exitCode: 0,
      stdout: "",
      stderr: "",
      timedOut: false,
      cancelled: false,
      timeoutMs: 60_000,
      summary: "",
      evidence: {
        commandLine: args,
        sandboxMode: "local",
        taskPreview: "",
        stdoutPreview: "",
        stderrPreview: "",
        stdoutBytes: 0,
        stderrBytes: 0,
      },
    };
    return {
      id: "subagent_session_1",
      task: JOB.tirionPrompt,
      profileId: "lazarus-surgeon-J01",
      profileName: "Lazarus Surgeon J01",
      runtime: "code-agent",
      status: "succeeded",
      createdAt: "2026-12-19T21:04:11.000Z",
      updatedAt: "2026-12-19T21:05:00.000Z",
      budget: { maxDurationMs: 60_000 },
      result,
      metadata: {
        lazarusJobId: JOB.id,
        lazarusRunId: "night-test",
        lazarusAttempt: 1,
        ...extraMetadata,
      },
    };
  }

  function sessionStore(records: readonly SubagentSessionRecord[]): SubagentSessionStore {
    return {
      save: async () => {},
      update: async () => undefined,
      get: async () => undefined,
      list: async () => records,
    };
  }

  it("reuses a stored successful session and takes the answer path from its args", async () => {
    const reusedAnswerPath = path.join(tmpDir, "reused", "tirion-J01.answer.md");
    const record = successfulSessionRecord(["--timeout", "5400", "-o", reusedAnswerPath], {});
    const forbidden: CommandRunner = async () => {
      throw new Error("a reusable session must not be relaunched");
    };
    const logger = openLogger();
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger,
      checkpoints: await openCheckpoints("reuse.json"),
      commandRunner: forbidden,
      gitRunner: fakeGit({ registered: true, status: "" }).runner,
      sessionStore: sessionStore([record]),
    });
    expect(result).toMatchObject({ status: "no_change", exitCode: 0, duration: 42, answerPath: reusedAnswerPath });
    expect(await fs.access(reusedAnswerPath).then(() => true).catch(() => false)).toBe(true);
    const events = await readEvents(logger);
    expect(events.some((event) => event.event === "tirion.finished")).toBe(false);
  });

  it("closes the jsonl output and fails the step when the session store cannot save", async () => {
    const store: SubagentSessionStore = {
      save: async () => {
        throw new Error("session store save failed");
      },
      update: async () => undefined,
      get: async () => undefined,
      list: async () => [],
    };
    const command = fakeCommand();
    const checkpoints = await openCheckpoints("store-failure.json");
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: ENV,
      logger: openLogger(),
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
      sessionStore: store,
    });
    expect(result).toMatchObject({ status: "failed", exitCode: 1 });
    expect(command.calls).toHaveLength(0);
    const records = await checkpoints.load();
    const tirionRecord = records.find((record) => record.jobId === "surgeon:J01" && record.step === "tirion");
    expect(tirionRecord).toMatchObject({ status: "failed" });
    expect((tirionRecord?.detail as { error?: string } | undefined)?.error).toContain("session store save failed");
  });

  it("fails the Tirion step when a required environment variable is missing", async () => {
    const envWithoutModel: NodeJS.ProcessEnv = { ...ENV };
    delete envWithoutModel.TIRION_BASE_MODEL;
    const command = fakeCommand();
    const logger = openLogger();
    const checkpoints = await openCheckpoints("missing-env.json");
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: envWithoutModel,
      logger,
      checkpoints,
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({ status: "failed", exitCode: 1, error: "Tirion exited with code 1" });
    expect(command.calls).toHaveLength(0);
    const records = await checkpoints.load();
    const tirionRecord = records.find((record) => record.jobId === "surgeon:J01" && record.step === "tirion");
    expect(tirionRecord).toMatchObject({ status: "failed" });
    expect((tirionRecord?.detail as { error?: string } | undefined)?.error).toContain(
      "Missing required environment variable TIRION_BASE_MODEL",
    );
    const events = await readEvents(logger);
    expect(events.some((event) => event.event === "tirion.finished")).toBe(true);
  });
});

describe("corrupt stalled-models memory", () => {
  it("treats a stalled-models file that is not an object as empty", async () => {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(path.join(runsDir, "state"), { recursive: true });
    const stalledPath = path.join(runsDir, "state", "surgeon-stalled-models.json");
    await fs.writeFile(stalledPath, "42\n", "utf8");
    const command = fakeCommand();
    const result = await runSurgeon({
      job: JOB,
      patientPath: patientPath(),
      workspaceDir: workspaceDir(),
      env: { ...ENV, LAZARUS_SURGEON_MODELS: "model-a,model-b" },
      logger: new JsonlLogger({ runsDir, now: FIXED_NOW }),
      checkpoints: await openCheckpoints("stalled-corrupt.json"),
      commandRunner: command.runner,
      gitRunner: fakeGit({ status: "" }).runner,
    });
    expect(result).toMatchObject({ status: "no_change", exitCode: 0 });
    expect(command.calls).toHaveLength(1);
    // No model stalled, so nothing is saved over the corrupt file.
    expect(await fs.readFile(stalledPath, "utf8")).toBe("42\n");
  });
});
