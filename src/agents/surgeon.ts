import {
  FileSubagentSessionStore,
  LocalSandbox,
  SubagentSupervisor,
  type SandboxCommandResult,
  type SandboxRunCommand,
  type SubagentRunResult,
  type SubagentSessionRecord,
  type SubagentSessionStore,
} from "@future-agi/omega-core";
import { execFile, type ExecFileOptions } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { JsonlLogger } from "../log/jsonl-logger.js";
import type { LogEvent } from "../log/jsonl-logger.js";
import type { CheckpointRecord, CheckpointStore, StepStatus } from "../state/checkpoint-store.js";
import { tracedCall } from "../tracing.js";
import type { Job } from "./planner.js";

export const DEFAULT_SURGEON_TIMEOUT_MINUTES = 90;

/** The budget for one Tirion try: LAZARUS_SURGEON_TIMEOUT_MINUTES must be a positive number; unset means the default. */
export function readSurgeonTimeoutMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LAZARUS_SURGEON_TIMEOUT_MINUTES?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_SURGEON_TIMEOUT_MINUTES;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("LAZARUS_SURGEON_TIMEOUT_MINUTES must be a positive number");
  }
  return value;
}

export const SURGEON_AUTHOR = "Lazarus Surgeon <lazarus@localhost>";
export const SURGEON_STEPS = ["start", "tirion", "commit"] as const;
export type SurgeonStep = (typeof SURGEON_STEPS)[number];

/** The exact environment and process controls given to the headless Tirion process. */
export interface TirionCommandOptions {
  cwd: string;
  env: Record<string, string>;
  inheritEnv: false;
  shell: false;
  timeoutMs: number;
  signal?: AbortSignal;
  onStdoutChunk?: (chunk: string) => void | Promise<void>;
  onStderrChunk?: (chunk: string) => void | Promise<void>;
}

export interface CommandOutcome {
  /** Null means the executable could not be started or did not exit normally. */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  cancelled?: boolean;
  promptedForInput?: boolean;
  duration?: number;
  /** Test runners can supply the answer that a real Tirion writes through -o. */
  answer?: string;
}

/** Injected process runner. The production implementation uses execFile, never a shell. */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: TirionCommandOptions,
) => Promise<CommandOutcome>;

export interface GitOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

/** Git is injected separately so tests never need a repository or make a commit. */
export type GitRunner = (args: readonly string[], cwd: string) => Promise<GitOutcome>;

/** Recognizes an interactive request instead of letting a headless run wait for a person. */
export function looksLikeInputPrompt(text: string): boolean {
  return (
    /(?:\[y\/n\]|\(y\/n\)|\(yes\/no\))/i.test(text) ||
    hasPressToContinue(text) ||
    /(?:do you want to|are you sure|would you like to|continue\?|proceed\?|enter\s+(?:your\s+)?(?:password|token|credentials|choice|selection|input))/i.test(
      text,
    )
  );
}

/** Linear-time equivalent of press\s+[^\n]{0,60}\s+to\s+continue (case-insensitive). */
function hasPressToContinue(text: string): boolean {
  for (let press = 0; press + 5 <= text.length; press++) {
    if (!matchesIgnoreCase(text, "press", press)) {
      continue;
    }
    const firstWhitespace = press + 5;
    if (!isWhitespace(text[firstWhitespace])) {
      continue;
    }
    let middleStart = firstWhitespace;
    while (isWhitespace(text[middleStart])) {
      middleStart++;
    }
    if (middleStart - firstWhitespace >= 2 && matchesToContinue(text, middleStart)) {
      return true;
    }
    for (let middleLength = 0; middleLength <= 60; middleLength++) {
      const cursor = middleStart + middleLength;
      if (cursor >= text.length) {
        break;
      }
      if (isWhitespace(text[cursor])) {
        let to = cursor;
        while (isWhitespace(text[to])) {
          to++;
        }
        if (matchesToContinue(text, to)) {
          return true;
        }
      }
      if (text[cursor] === "\n") {
        break;
      }
    }
  }
  return false;
}

function matchesToContinue(text: string, to: number): boolean {
  if (!matchesIgnoreCase(text, "to", to)) {
    return false;
  }
  let cursor = to + 2;
  if (!isWhitespace(text[cursor])) {
    return false;
  }
  while (isWhitespace(text[cursor])) {
    cursor++;
  }
  return matchesIgnoreCase(text, "continue", cursor);
}

function matchesIgnoreCase(text: string, literal: string, offset: number): boolean {
  return text.slice(offset, offset + literal.length).toLowerCase() === literal;
}

function isWhitespace(character: string | undefined): boolean {
  return character !== undefined && /\s/.test(character);
}

/** Runs Tirion with an allowlisted environment, closed stdin, streaming output and a hard timeout. */
export function runTirionCommand(
  file: string,
  args: readonly string[],
  options: TirionCommandOptions,
): Promise<CommandOutcome> {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    let prompted = false;
    let promptScan = "";
    let writes: Promise<void> = Promise.resolve();
    const execOptions: ExecFileOptions & { inheritEnv: false } = {
      cwd: options.cwd,
      env: options.env,
      inheritEnv: false,
      shell: false,
      timeout: options.timeoutMs,
      killSignal: "SIGTERM",
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    };

    const child = execFile(file, [...args], execOptions, (error, stdout, stderr) => {
      void (async () => {
        await writes;
        const processError = error as (NodeJS.ErrnoException & { killed?: boolean; signal?: string }) | null;
        const cancelled = options.signal?.aborted === true;
        const timedOut =
          !prompted &&
          !cancelled &&
          processError?.killed === true &&
          (processError.code === null || processError.code === undefined);
        resolve({
          exitCode: error === null ? 0 : typeof processError?.code === "number" ? processError.code : null,
          stdout: typeof stdout === "string" ? stdout : String(stdout),
          stderr: typeof stderr === "string" ? stderr : String(stderr),
          timedOut,
          cancelled,
          promptedForInput: prompted,
          duration: Math.max(0, Math.round(performance.now() - started)),
        });
      })().catch(reject);
    });

    // EOF on stdin makes an interactive prompt fail instead of waiting for a human.
    child.stdin?.end();

    const inspect = (chunk: string) => {
      promptScan = `${promptScan}${chunk}`.slice(-4000);
      if (!prompted && looksLikeInputPrompt(promptScan)) {
        prompted = true;
        child.kill();
      }
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      inspect(chunk);
      if (options.onStdoutChunk !== undefined) {
        writes = writes.then(() => options.onStdoutChunk!(chunk));
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      inspect(chunk);
      if (options.onStderrChunk !== undefined) {
        writes = writes.then(() => options.onStderrChunk!(chunk));
      }
    });
  });
}

/** Returns the environment for git commands: non-interactive, no credential prompts, fixed PATH. */
export function gitCommandEnv(home: string | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: "/usr/bin:/bin",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    GCM_INTERACTIVE: "never",
  };
  if (home !== undefined) {
    env.HOME = home;
  }
  return env;
}

/** Default git runner. Non-zero exits are returned for the caller to handle. */
export function runGitCommand(args: readonly string[], cwd: string): Promise<GitOutcome> {
  const env: NodeJS.ProcessEnv = { ...gitCommandEnv(process.env.HOME), PATH: "/usr/bin:/bin" };
  return new Promise((resolve) => {
    const child = execFile(
      "git",
      [...args],
      { cwd, env, shell: false, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 600000, killSignal: "SIGTERM" },
      (error, stdout, stderr) => {
        if (error !== null && error.name === "Error" && error.message?.includes("timeout")) {
          resolve({
            exitCode: null,
            stdout: typeof stdout === "string" ? stdout : String(stdout),
            stderr: "git command timed out after 10 minutes\n",
          });
          return;
        }
        const code = (error as NodeJS.ErrnoException | null)?.code;
        resolve({
          exitCode: error === null ? 0 : typeof code === "number" ? code : null,
          stdout: typeof stdout === "string" ? stdout : String(stdout),
          stderr:
            typeof stderr === "string" && stderr !== ""
              ? stderr
              : error === null
                ? ""
                : `${error.message}\n`,
        });
      },
    );
  });
}

/** Copies only the variables Tirion is allowed to see. */
export function buildTirionEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const allowed = new Set(["PATH", "HOME", "NVIDIA_API_KEY", "TIRION_SETTINGS_PATH"]);
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && (allowed.has(name) || name.startsWith("TIRION_"))) {
      result[name] = value;
    }
  }
  return result;
}

/** Builds the Tirion argv as separate words, including the answer artifact from the workflow. */
export function buildTirionArgs(
  job: Pick<Job, "tirionPrompt">,
  answerPath: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const providerProfile = requiredEnv(env, "TIRION_PROVIDER_PROFILE");
  const baseModel = requiredEnv(env, "TIRION_BASE_MODEL");
  const timeoutSeconds = readSurgeonTimeoutMinutes(env) * 60;
  return [
    "--prompt",
    job.tirionPrompt,
    "--build-provider-profile",
    providerProfile,
    "--build-base-model",
    baseModel,
    "--mode",
    "build",
    "--access",
    "auto",
    "--allow-network",
    "--prompt-permission-mode",
    "allow-and-record",
    "--timeout",
    String(timeoutSeconds),
    "--format",
    "jsonl",
    "-o",
    answerPath,
  ];
}

/** Omega session bookkeeping uses this sandbox; only its execFile command override runs processes. */
class ExecFileSandbox extends LocalSandbox {
  lastOutcome: CommandOutcome | undefined;

  constructor(
    private readonly worktreePath: string,
    private readonly environment: Record<string, string>,
    private readonly runner: CommandRunner,
    private readonly timeoutMs: number,
  ) {
    super({
      mode: "local",
      root: worktreePath,
      network: "full",
      inheritEnv: false,
      env: environment,
      timeoutMs,
    });
  }

  override async run(command: SandboxRunCommand): Promise<SandboxCommandResult> {
    // Omega adds its own placement variables to command.env. Ignore that object
    // and reuse the explicit allowlist so no additional host variable leaks in.
    const timeoutMs = command.timeoutMs ?? this.timeoutMs;
    const outcome = await this.runner(command.command, command.args ?? [], {
      cwd: this.worktreePath,
      env: this.environment,
      inheritEnv: false,
      shell: false,
      timeoutMs,
      ...(command.signal !== undefined ? { signal: command.signal } : {}),
      ...(command.onStdoutChunk !== undefined ? { onStdoutChunk: command.onStdoutChunk } : {}),
      ...(command.onStderrChunk !== undefined ? { onStderrChunk: command.onStderrChunk } : {}),
    });
    const promptedForInput =
      outcome.promptedForInput === true || looksLikeInputPrompt(`${outcome.stdout}\n${outcome.stderr}`);
    this.lastOutcome = { ...outcome, promptedForInput };
    return {
      exitCode: promptedForInput ? 1 : (outcome.exitCode ?? 1),
      stdout: outcome.stdout,
      stderr: outcome.stderr,
      timedOut: outcome.timedOut === true,
      cancelled: outcome.cancelled === true,
      timeoutMs,
    };
  }
}

export interface WorktreeOptions {
  patientPath: string;
  worktreePath: string;
  branch: string;
  targetBranch: string;
  gitRunner?: GitRunner;
}

/** Creates the job worktree once, reusing either an existing registration or branch. */
export async function prepareWorktree(options: WorktreeOptions): Promise<string> {
  const git = options.gitRunner ?? runGitCommand;
  const patientPath = path.resolve(options.patientPath);
  const worktreePath = path.resolve(options.worktreePath);
  const listed = await git(["worktree", "list", "--porcelain"], patientPath);
  assertGitOk(listed, "git worktree list");
  const registered = listed.stdout.split(/\r?\n/).some(
    (line) => line.startsWith("worktree ") && path.resolve(line.slice("worktree ".length)) === worktreePath,
  );
  if (registered) {
    return worktreePath;
  }

  const branch = await git(["show-ref", "--verify", "--quiet", `refs/heads/${options.branch}`], patientPath);
  if (branch.exitCode !== 0 && branch.exitCode !== 1) {
    assertGitOk(branch, "git show-ref");
  }
  await fs.mkdir(path.dirname(worktreePath), { recursive: true });
  const args =
    branch.exitCode === 0
      ? ["worktree", "add", worktreePath, options.branch]
      : ["worktree", "add", "-b", options.branch, worktreePath, options.targetBranch];
  assertGitOk(await git(args, patientPath), "git worktree add");
  return worktreePath;
}

export interface CommitOutcome {
  status: "committed" | "no_change";
  commitSha: string | null;
}

/** Stages everything Tirion changed, then creates exactly one surgeon-authored commit. */
export async function commitChanges(
  job: Job,
  worktreePath: string,
  gitRunner: GitRunner = runGitCommand,
): Promise<CommitOutcome> {
  const status = await gitRunner(["status", "--porcelain"], worktreePath);
  assertGitOk(status, "git status");
  if (status.stdout.trim() === "") {
    return { status: "no_change", commitSha: null };
  }

  assertGitOk(await gitRunner(["add", "--all"], worktreePath), "git add");
  const message = `job ${job.id}: ${job.title}`;
  assertGitOk(
    await gitRunner(["commit", "-m", message, `--author=${SURGEON_AUTHOR}`], worktreePath),
    "git commit",
  );
  const head = await gitRunner(["rev-parse", "HEAD"], worktreePath);
  assertGitOk(head, "git rev-parse");
  const commitSha = head.stdout.trim();
  if (commitSha === "") {
    throw new Error("git rev-parse returned an empty commit sha");
  }
  return { status: "committed", commitSha };
}

export type SurgeonStatus = "committed" | "no_change" | "failed";

/** The durable result of the Tirion step, sufficient to resume without launching it again. */
export interface TirionStepResult {
  ok: boolean;
  exitCode: number;
  /** Wall-clock duration in milliseconds. */
  duration: number;
  answerPath: string;
  jsonlPath: string;
  timedOut: boolean;
  promptedForInput: boolean;
  /** The trace id of the traced Tirion session; absent when tracing recorded none. */
  traceId?: string | null;
  error?: string;
}

export interface SurgeonResult {
  jobId: string;
  branch: string;
  commitSha: string | null;
  exitCode: number;
  /** Tirion's wall-clock duration in milliseconds. */
  duration: number;
  answerPath: string;
  status: SurgeonStatus;
  timedOut?: boolean;
  promptedForInput?: boolean;
  error?: string;
}

export interface SurgeonOptions {
  job: Job;
  /** The existing patient checkout under workspace/target. */
  patientPath: string;
  /** Defaults to workspace, producing workspace/worktrees/<job-id>. */
  workspaceDir?: string;
  /** An explicit override is useful for an embedding runner; the default follows the contract. */
  worktreePath?: string;
  /** Defaults to TARGET_BRANCH, then main. */
  targetBranch?: string;
  env?: NodeJS.ProcessEnv;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  runsDir?: string;
  now?: () => Date;
  commandRunner?: CommandRunner;
  gitRunner?: GitRunner;
  /** Defaults to runs/state/tirion-sessions.json through Omega's file store. */
  sessionStore?: SubagentSessionStore;
  sessionStorePath?: string;
  /** Night-runner attempt (1 or 2). Kept separate so a retry cannot reuse attempt 1's checkpoints. */
  attempt?: number;
}

/** Runs one planned job. A non-zero, timed-out or interactive Tirion run is a result, never a retry. */
export async function runSurgeon(options: SurgeonOptions): Promise<SurgeonResult> {
  const { job } = options;
  const env = options.env ?? process.env;
  // A bad budget fails here, before the started event, the worktree or Tirion itself.
  const timeoutMinutes = readSurgeonTimeoutMinutes(env);
  const timeoutMs = timeoutMinutes * 60 * 1000;
  const logger = options.logger ?? new JsonlLogger({ runsDir: options.runsDir, now: options.now });
  const patientPath = path.resolve(options.patientPath);
  const worktreePath = path.resolve(
    options.worktreePath ?? path.join(options.workspaceDir ?? "workspace", "worktrees", job.id),
  );
  const targetBranch = options.targetBranch ?? (env.TARGET_BRANCH?.trim() || "main");
  const artifactDir = path.resolve(logger.runsDir, logger.runStamp);
  const artifactSuffix = options.attempt === undefined ? "" : `-attempt-${options.attempt}`;
  const answerPath = path.join(artifactDir, `tirion-${job.id}${artifactSuffix}.answer.md`);
  const jsonlPath = path.join(artifactDir, `tirion-${job.id}${artifactSuffix}.jsonl`);
  const checkpointJob = `surgeon:${job.id}${options.attempt === undefined ? "" : `:attempt:${options.attempt}`}`;
  const records = new Map<string, CheckpointRecord>();
  for (const record of (await options.checkpoints?.load()) ?? []) {
    records.set(`${record.jobId}:${record.step}`, record);
  }
  const previous = (step: SurgeonStep) => records.get(`${checkpointJob}:${step}`);

  await logger.log({
    agent: "surgeon",
    event: "surgeon.started",
    job: job.id,
    detail: { branch: job.branch, worktreePath, doneCondition: job.doneCondition, timeoutMinutes },
  });

  if (previous("start")?.status !== "done") {
    try {
      await mark(options.checkpoints, checkpointJob, "start", "running");
      await prepareWorktree({
        patientPath,
        worktreePath,
        branch: job.branch,
        targetBranch,
        gitRunner: options.gitRunner,
      });
      await mark(options.checkpoints, checkpointJob, "start", "done", { worktreePath, targetBranch });
    } catch (error) {
      const detail = failedTirion(answerPath, jsonlPath, describe(error));
      await mark(options.checkpoints, checkpointJob, "start", "failed", { error: detail.error });
      return toResult(job, detail, "failed", null);
    }
  }

  let tirion: TirionStepResult;
  let logFinished = false;
  const finishedTirion = previous("tirion");
  if (finishedTirion?.status === "done") {
    // A done checkpoint is never an excuse to launch a successful run again,
    // even if an older record lacks the payload needed for the commit step.
    tirion =
      finishedTirion.detail === undefined
        ? failedTirion(answerPath, jsonlPath, "The finished Tirion checkpoint has no result payload")
        : (finishedTirion.detail as TirionStepResult);
  } else {
    try {
      await mark(options.checkpoints, checkpointJob, "tirion", "running");
      const execution = await tracedCall("surgeon.tirion", () =>
        executeTirion({
          job,
          worktreePath,
          answerPath,
          jsonlPath,
          env,
          timeoutMs,
          commandRunner: options.commandRunner ?? runTirionCommand,
          sessionStore: options.sessionStore,
          sessionStorePath:
            options.sessionStorePath ?? path.join(path.resolve(logger.runsDir), "state", "tirion-sessions.json"),
          workflowRunId: options.checkpoints?.runId,
          runId: options.checkpoints?.runId,
          attempt: options.attempt,
        }),
      );
      tirion = { ...execution.value.detail, traceId: execution.traceId };
      logFinished = !execution.value.reused;
      await mark(options.checkpoints, checkpointJob, "tirion", tirion.ok ? "done" : "failed", tirion);
    } catch (error) {
      tirion = failedTirion(answerPath, jsonlPath, describe(error));
      logFinished = true;
      await ensureTirionArtifacts(answerPath, jsonlPath);
      await mark(options.checkpoints, checkpointJob, "tirion", "failed", tirion);
    }
  }

  if (logFinished) {
    await logger.log({
      agent: "surgeon",
      event: "tirion.finished",
      job: job.id,
      detail: {
        exitCode: tirion.exitCode,
        duration: tirion.duration,
        timedOut: tirion.timedOut,
        promptedForInput: tirion.promptedForInput,
        traceId: tirion.traceId ?? null,
      },
    });
  }

  // Soft exit: non-zero exit without timeout or input prompt, but worktree has changes.
  // Commit the changes and continue to the Verifier.
  if (!tirion.ok && !tirion.timedOut && !tirion.promptedForInput) {
    const gitRunner = options.gitRunner ?? runGitCommand;
    const status = await gitRunner(["status", "--porcelain"], worktreePath);
    if (status.exitCode === 0 && status.stdout.trim() !== "") {
      const reason = await readRunOutcomeReason(tirion.jsonlPath);
      await logger.log({
        agent: "surgeon",
        event: "tirion.incomplete",
        job: job.id,
        detail: { exitCode: tirion.exitCode, reason },
      });
      const commit = await commitChanges(job, worktreePath, gitRunner);
      const result = toResult(job, tirion, commit.status, commit.commitSha);
      await mark(options.checkpoints, checkpointJob, "commit", "done", result, commit.commitSha ?? undefined);
      await logger.log({
        agent: "surgeon",
        event: commit.status === "committed" ? "surgeon.committed" : "surgeon.no_change",
        job: job.id,
        detail: { commitSha: commit.commitSha },
      });
      return result;
    }
  }

  if (!tirion.ok) {
    return toResult(job, tirion, "failed", null);
  }

  const finishedCommit = previous("commit");
  if (finishedCommit?.status === "done") {
    if (finishedCommit.detail !== undefined) {
      return finishedCommit.detail as SurgeonResult;
    }
    return toResult(
      job,
      tirion,
      finishedCommit.commitSha === undefined ? "no_change" : "committed",
      finishedCommit.commitSha ?? null,
    );
  }

  try {
    await mark(options.checkpoints, checkpointJob, "commit", "running");
    const commit = await commitChanges(job, worktreePath, options.gitRunner);
    const result = toResult(job, tirion, commit.status, commit.commitSha);
    await mark(options.checkpoints, checkpointJob, "commit", "done", result, commit.commitSha ?? undefined);
    await logger.log({
      agent: "surgeon",
      event: commit.status === "committed" ? "surgeon.committed" : "surgeon.no_change",
      job: job.id,
      detail: { commitSha: commit.commitSha },
    });
    return result;
  } catch (error) {
    const failed = { ...tirion, ok: false, error: describe(error) };
    const result = toResult(job, failed, "failed", null);
    await mark(options.checkpoints, checkpointJob, "commit", "failed", result);
    return result;
  }
}

interface ExecuteTirionOptions {
  job: Job;
  worktreePath: string;
  answerPath: string;
  jsonlPath: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  commandRunner: CommandRunner;
  sessionStore?: SubagentSessionStore;
  sessionStorePath: string;
  workflowRunId?: string;
  attempt?: number;
  runId?: string;
}

interface TirionExecution {
  detail: TirionStepResult;
  reused: boolean;
}

/** Executes through Omega's supervisor and durable session store, with execFile as the process primitive. */
async function executeTirion(options: ExecuteTirionOptions): Promise<TirionExecution> {
  const store = options.sessionStore ?? new FileSubagentSessionStore(options.sessionStorePath);
  const previous = await reusableSuccessfulSession(store, options.job.id, options.attempt, options.runId);
  if (previous?.result !== undefined) {
    const answerPath =
      metadataString(previous, "answerPath") ?? argumentValue(previous.result.args, "-o") ?? options.answerPath;
    const jsonlPath = metadataString(previous, "jsonlPath") ?? options.jsonlPath;
    await ensureAnswerFile(answerPath);
    return {
      reused: true,
      detail: {
        ok: true,
        exitCode: previous.result.exitCode,
        duration: previous.result.durationMs,
        answerPath,
        jsonlPath,
        timedOut: false,
        promptedForInput: false,
      },
    };
  }

  const args = buildTirionArgs(options.job, options.answerPath, options.env);
  const environment = buildTirionEnv(options.env);
  const sandbox = new ExecFileSandbox(
    options.worktreePath,
    environment,
    options.commandRunner,
    options.timeoutMs,
  );
  const supervisor = new SubagentSupervisor({ store });
  await fs.mkdir(path.dirname(options.jsonlPath), { recursive: true });
  const output = await fs.open(options.jsonlPath, "w");
  let outputClosed = false;
  let sawChunk = false;
  let writes: Promise<void> = Promise.resolve();
  const onStdoutChunk = (chunk: string) => {
    sawChunk = true;
    writes = writes.then(async () => {
      await output.write(chunk);
    });
    return writes;
  };
  const started = performance.now();

  try {
    const session = await supervisor.start({
      task: options.job.tirionPrompt,
      profile: {
        id: `lazarus-surgeon-${options.job.id}`,
        name: `Lazarus Surgeon ${options.job.id}`,
        runtime: "code-agent",
        command: "tirion",
        args,
        cwd: options.worktreePath,
        env: environment,
        timeoutMs: options.timeoutMs,
      },
      sandbox,
      cwd: options.worktreePath,
      env: environment,
      stdin: "",
      timeoutMs: options.timeoutMs,
      metadata: {
        lazarusJobId: options.job.id,
        answerPath: options.answerPath,
        jsonlPath: options.jsonlPath,
        ...(options.attempt === undefined ? {} : { lazarusAttempt: options.attempt }),
        ...(options.runId === undefined ? {} : { lazarusRunId: options.runId }),
      },
      ...(options.workflowRunId !== undefined
        ? { parent: { runId: options.workflowRunId, workflowRunId: options.workflowRunId } }
        : {}),
      onStdoutChunk,
    });
    const finished = await supervisor.wait(session.id);
    await writes;
    if (!sawChunk && finished.result?.stdout) {
      await output.write(finished.result.stdout);
    }
    await output.close();
    outputClosed = true;

    const result = finished.result;
    const exitCode = result?.exitCode ?? 1;
    const timedOut = result?.timedOut === true || finished.status === "timed_out";
    const promptedForInput =
      sandbox.lastOutcome?.promptedForInput === true ||
      looksLikeInputPrompt(`${result?.stdout ?? ""}\n${result?.stderr ?? ""}`);
    const ok =
      finished.status === "succeeded" &&
      result?.status === "succeeded" &&
      exitCode === 0 &&
      !timedOut &&
      !promptedForInput;
    const duration = sandbox.lastOutcome?.duration ?? result?.durationMs ?? Math.round(performance.now() - started);
    await ensureAnswerFile(options.answerPath, sandbox.lastOutcome?.answer);
    return {
      reused: false,
      detail: {
        ok,
        exitCode,
        duration,
        answerPath: options.answerPath,
        jsonlPath: options.jsonlPath,
        timedOut,
        promptedForInput,
        ...(ok
          ? {}
          : { error: tirionFailure(exitCode, timedOut, promptedForInput, finished.error) }),
      },
    };
  } finally {
    await writes;
    if (!outputClosed) {
      await output.close();
    }
    supervisor.dispose();
    await sandbox.dispose();
  }
}

async function reusableSuccessfulSession(
  store: SubagentSessionStore,
  jobId: string,
  attempt?: number,
  runId?: string,
): Promise<SubagentSessionRecord | undefined> {
  if (runId === undefined) {
    return undefined;
  }
  const sessions = await store.list();
  for (let index = sessions.length - 1; index >= 0; index -= 1) {
    const session = sessions[index];
    if (
      session.metadata?.lazarusJobId === jobId &&
      (session.metadata?.lazarusAttempt ?? 1) === (attempt ?? 1) &&
      session.metadata?.lazarusRunId === runId &&
      session.status === "succeeded" &&
      session.result?.status === "succeeded" &&
      session.result.exitCode === 0 &&
      !session.result.timedOut
    ) {
      return session;
    }
  }
  return undefined;
}

function metadataString(session: SubagentSessionRecord, key: string): string | undefined {
  const value = session.metadata?.[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function argumentValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
}

function failedTirion(answerPath: string, jsonlPath: string, error: string): TirionStepResult {
  return {
    ok: false,
    exitCode: 1,
    duration: 0,
    answerPath,
    jsonlPath,
    timedOut: false,
    promptedForInput: false,
    error,
  };
}

function toResult(
  job: Job,
  tirion: TirionStepResult,
  status: SurgeonStatus,
  commitSha: string | null,
): SurgeonResult {
  return {
    jobId: job.id,
    branch: job.branch,
    commitSha,
    exitCode: tirion.exitCode,
    duration: tirion.duration,
    answerPath: tirion.answerPath,
    status,
    ...(tirion.timedOut ? { timedOut: true } : {}),
    ...(tirion.promptedForInput ? { promptedForInput: true } : {}),
    ...(tirion.error !== undefined && status === "failed" ? { error: tirion.error } : {}),
  };
}

function tirionFailure(exitCode: number, timedOut: boolean, prompted: boolean, fallback?: string): string {
  if (timedOut) {
    return "Tirion timed out";
  }
  if (prompted) {
    return "Tirion requested interactive input";
  }
  if (exitCode !== 0) {
    return `Tirion exited with code ${exitCode}`;
  }
  return fallback ?? "Tirion did not succeed";
}

async function ensureTirionArtifacts(answerPath: string, jsonlPath: string): Promise<void> {
  await fs.mkdir(path.dirname(answerPath), { recursive: true });
  await fs.writeFile(jsonlPath, "", { encoding: "utf8", flag: "a" });
  await ensureAnswerFile(answerPath);
}

async function ensureAnswerFile(answerPath: string, answer = ""): Promise<void> {
  await fs.mkdir(path.dirname(answerPath), { recursive: true });
  try {
    await fs.access(answerPath);
  } catch {
    await fs.writeFile(answerPath, answer, "utf8");
  }
}

async function mark(
  checkpoints: CheckpointStore | undefined,
  jobId: string,
  step: SurgeonStep,
  status: StepStatus,
  detail?: unknown,
  commitSha?: string,
): Promise<void> {
  await checkpoints?.markStep(jobId, step, status, commitSha, detail);
}

function requiredEnv(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]?.trim();
  if (value === undefined || value === "") {
    throw new Error(`Missing required environment variable ${name} for the Tirion Surgeon`);
  }
  return value;
}

function assertGitOk(outcome: GitOutcome, command: string): void {
  if (outcome.exitCode !== 0) {
    throw new Error(`${command} failed${outcome.exitCode === null ? "" : ` with code ${outcome.exitCode}`}: ${outcome.stderr.trim()}`);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Reads the last "run_outcome" event from a Tirion jsonl file and returns its reason.
 * Returns null if the file is missing, unreadable, contains no run_outcome event,
 * or the last run_outcome event carries no reason.
 */
async function readRunOutcomeReason(jsonlPath: string): Promise<string | null> {
  try {
    const content = await fs.readFile(jsonlPath, "utf8");
    const lines = content.trim().split("\n");
    let reason: string | null = null;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        const lineReason = runOutcomeReason(parsed);
        if (lineReason !== undefined) {
          reason = lineReason;
        }
      } catch {
        // Ignore malformed JSON lines
      }
    }
    return reason;
  } catch {
    return null;
  }
}

/**
 * Extracts the reason from one parsed jsonl line in the real Tirion shape:
 * {"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"..."}}}.
 * Returns undefined for lines that are not run_outcome events; otherwise the
 * reason string, or null when data.outcome.reason is missing or not a string.
 */
function runOutcomeReason(parsed: unknown): string | null | undefined {
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as Record<string, unknown>).type !== "run_outcome"
  ) {
    return undefined;
  }
  const record = parsed as Record<string, unknown>;
  const data = record.data;
  const outcome = typeof data === "object" && data !== null ? (data as Record<string, unknown>).outcome : undefined;
  const reason =
    typeof outcome === "object" && outcome !== null ? (outcome as Record<string, unknown>).reason : undefined;
  return typeof reason === "string" ? reason : null;
}
