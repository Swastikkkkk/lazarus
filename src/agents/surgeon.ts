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
import { patientInstallCommand } from "./triage.js";

export const DEFAULT_SURGEON_TIMEOUT_MINUTES = 90;
export const DEFAULT_SURGEON_QUICK_FAIL_SECONDS = 90;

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

export const DEFAULT_SURGEON_FIRST_ANSWER_SECONDS = 420;

/** The failure reason once every configured model went silent. */
export const ALL_MODELS_SILENT_REASON = "every Surgeon model was silent";

/** A Tirion session id the night will remember: sess_ followed by lowercase alphanumerics. */
const SESSION_ID_PATTERN = /^sess_[a-z0-9]+$/;

/** How a job's last Surgeon try ended: "time" when it used up its budget, else "other". */
export type SurgeonTryEnding = "time" | "other";

/**
 * The Tirion session the night remembers per job, next to the remembered model:
 * the stream_header session id and how the try ended. A retry whose previous try
 * ended with "time" continues this session on the same profile and model.
 */
export interface JobSessionMemory {
  /** The stream_header session id, only when it matched the sess_ shape. */
  sessionId?: string;
  /** How the try ended: "time" when it used up its budget, else "other". */
  ended: SurgeonTryEnding;
}

/** A model that failed fast this many times in one night is benched for the rest of the night. */
export const SURGEON_BENCH_THRESHOLD = 2;

/** The fixed instruction of a resumed try's prompt: the session continues where it stopped. */
export const RESUME_PROMPT_INTRO =
  "Continue this job. Your last try ran out of time. Do not repeat the investigation: make the change now, run the check once, and finish.";

/** The marker night.ts writes before the failure reasons of a retry prompt. */
const FAILURE_REASONS_MARKER = "The previous attempt failed for these reasons:";

/**
 * The models the Surgeon tries, in order: LAZARUS_SURGEON_MODELS is a comma or space
 * separated list of model entries; unset or empty means just TIRION_BASE_MODEL, so today's
 * behaviour holds. An entry without "|" uses TIRION_PROVIDER_PROFILE as today.
 * An entry written as "profile|model" (for example "nvidia|nvidia/nemotron-3-ultra")
 * uses that profile with --build-provider-profile. A repeated profile and model pair is
 * kept once, in its first position; the same model under a different profile is kept.
 */
export interface SurgeonModelEntry {
  model: string;
  profile: string;
}

export function readSurgeonModels(env: NodeJS.ProcessEnv = process.env): SurgeonModelEntry[] {
  const raw = env.LAZARUS_SURGEON_MODELS?.trim();
  if (raw === undefined || raw === "") {
    return [{ model: requiredEnv(env, "TIRION_BASE_MODEL"), profile: requiredEnv(env, "TIRION_PROVIDER_PROFILE") }];
  }
  const models: SurgeonModelEntry[] = [];
  const seenEntries = new Set<string>();
  for (const part of raw.split(/[,\s]+/)) {
    if (part === "") continue;
    let model: string;
    let profile: string;
    const pipeIndex = part.indexOf("|");
    if (pipeIndex >= 0) {
      profile = part.slice(0, pipeIndex);
      model = part.slice(pipeIndex + 1);
    } else {
      model = part;
      profile = requiredEnv(env, "TIRION_PROVIDER_PROFILE");
    }
    const entryKey = `${profile}|${model}`;
    if (model !== "" && !seenEntries.has(entryKey)) {
      seenEntries.add(entryKey);
      models.push({ model, profile });
    }
  }
  if (models.length === 0) {
    return [{ model: requiredEnv(env, "TIRION_BASE_MODEL"), profile: requiredEnv(env, "TIRION_PROVIDER_PROFILE") }];
  }
  return models;
}

/** The quick failure budget: LAZARUS_SURGEON_QUICK_FAIL_SECONDS must be a positive number; unset means the default. */
export function readSurgeonQuickFailSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LAZARUS_SURGEON_QUICK_FAIL_SECONDS?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_SURGEON_QUICK_FAIL_SECONDS;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("LAZARUS_SURGEON_QUICK_FAIL_SECONDS must be a positive number");
  }
  return value;
}

/** The silence budget: LAZARUS_SURGEON_FIRST_ANSWER_SECONDS must be a positive number; unset means the default. */
export function readSurgeonFirstAnswerSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LAZARUS_SURGEON_FIRST_ANSWER_SECONDS?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_SURGEON_FIRST_ANSWER_SECONDS;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("LAZARUS_SURGEON_FIRST_ANSWER_SECONDS must be a positive number");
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
  /** True when the stall watch killed the process before the model answered. */
  stalled?: boolean;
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

/** How much recent scannable text the streaming prompt scan keeps. */
const PROMPT_SCAN_WINDOW = 4000;

/**
 * The jsonl event types whose text the model itself streamed: its reasoning and its
 * answer. Tirion runs headless with stdin closed, so the model's own words are never
 * an interactive prompt and must not reach the prompt scan.
 */
const MODEL_TEXT_EVENT_TYPES: ReadonlySet<string> = new Set(["reasoning_delta", "text_delta"]);

/** True when a stdout line is a jsonl event carrying the model's own streamed text. */
export function isModelTextEventLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) {
      return false;
    }
    const type = (parsed as Record<string, unknown>).type;
    return typeof type === "string" && MODEL_TEXT_EVENT_TYPES.has(type);
  } catch {
    return false;
  }
}

export interface StdoutPromptScanChunk {
  /** The complete lines of this chunk that are not model text events, newlines kept. */
  scannable: string;
  /** The unfinished line to prepend to the next chunk. */
  tail: string;
}

/**
 * Splits Tirion's stdout stream into complete lines and drops the model's own text
 * events, so the prompt scan only sees plain lines and the other jsonl events (tool
 * output, permission requests). Chunks can split lines: only complete lines are
 * classified and the unfinished tail is kept for the next chunk. A tail that cannot
 * open a jsonl object line can never be a model text event, so it is safe to scan
 * right away; an interactive prompt without a trailing newline is caught that way.
 */
export function splitStdoutForPromptScan(tail: string, chunk: string): StdoutPromptScanChunk {
  const combined = `${tail}${chunk}`;
  const lastNewline = combined.lastIndexOf("\n");
  if (lastNewline >= 0) {
    const scannable = combined
      .slice(0, lastNewline + 1)
      .split("\n")
      .filter((line) => !isModelTextEventLine(line))
      .join("\n");
    return { scannable, tail: combined.slice(lastNewline + 1) };
  }
  if (combined.trimStart().startsWith("{")) {
    return { scannable: "", tail: combined };
  }
  return { scannable: combined, tail: "" };
}

/**
 * The text the finished-outcome prompt scan sees: stdout with the model's own text
 * events removed, then stderr. The streaming scan drops the same events, so a
 * re-check of the finished output cannot flag the model's reasoning again.
 */
export function promptScanText(stdout: string, stderr: string): string {
  return `${stripModelTextEvents(stdout)}\n${stderr}`;
}

function stripModelTextEvents(stdout: string): string {
  return stdout
    .split("\n")
    .filter((line) => !isModelTextEventLine(line))
    .join("\n");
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
    let stdoutTail = "";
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

    const scan = (text: string) => {
      promptScan = `${promptScan}${text}`.slice(-PROMPT_SCAN_WINDOW);
      if (!prompted && looksLikeInputPrompt(promptScan)) {
        prompted = true;
        child.kill();
      }
    };
    // Stdout is jsonl: the model's own text events are dropped and the unfinished
    // line waits for its newline. Stderr is scanned whole, as today.
    const inspectStdout = (chunk: string) => {
      const { scannable, tail } = splitStdoutForPromptScan(stdoutTail, chunk);
      stdoutTail = tail;
      scan(scannable);
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      inspectStdout(chunk);
      if (options.onStdoutChunk !== undefined) {
        writes = writes.then(() => options.onStdoutChunk!(chunk));
      }
    });
    child.stderr?.on("data", (chunk: string) => {
      scan(chunk);
      if (options.onStderrChunk !== undefined) {
        writes = writes.then(() => options.onStderrChunk!(chunk));
      }
    });
  });
}

/** Why a silent model was killed. */
export type SurgeonStallReason = "stream_reconnect" | "no_answer_delta";

/** What one parsed Tirion jsonl line means for the stall watch: an answer, a stall signal or neither. */
export type StallLineVerdict = "answer" | "stall" | "none";

/**
 * Classifies one parsed Tirion jsonl line. A "provider_retry" whose data.reason is
 * "stream_reconnect" is the silent-model signal; reasoning_delta, text_delta and
 * tool_call_started lines whose call_id is not a planner_ call are the model answering.
 */
export function classifyStallLine(parsed: unknown): StallLineVerdict {
  if (typeof parsed !== "object" || parsed === null) {
    return "none";
  }
  const record = parsed as Record<string, unknown>;
  if (record.type === "provider_retry") {
    const data = record.data;
    return typeof data === "object" && data !== null && (data as Record<string, unknown>).reason ===
      "stream_reconnect"
      ? "stall"
      : "none";
  }
  if (record.type === "reasoning_delta" || record.type === "text_delta") {
    return "answer";
  }
  if (record.type === "tool_call_started") {
    const callId = toolCallIdOf(record);
    return callId !== undefined && callId.startsWith("planner_") ? "none" : "answer";
  }
  return "none";
}

function toolCallIdOf(record: Record<string, unknown>): string | undefined {
  const data = record.data;
  if (typeof data === "object" && data !== null) {
    const fromData = (data as Record<string, unknown>).call_id;
    if (typeof fromData === "string") {
      return fromData;
    }
  }
  const fromRecord = record.call_id;
  return typeof fromRecord === "string" ? fromRecord : undefined;
}

/**
 * Watches Tirion's stdout jsonl for the model's first answer. Chunks can split lines,
 * so lines are buffered until their newline; the first-answer timer fires while no
 * answer line has been seen. Exactly one stall is reported, then the watch is done.
 */
export class TirionAnswerWatch {
  private sawAnswer = false;
  private lineBuffer = "";
  private fired = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly firstAnswerMs: number,
    private readonly onStall: (reason: SurgeonStallReason) => void,
  ) {}

  /** Starts the first-answer timer; call once the process is on its way. */
  arm(): void {
    this.timer = setTimeout(() => {
      if (!this.sawAnswer) {
        this.fire("no_answer_delta");
      }
    }, this.firstAnswerMs);
  }

  /** Feeds one stdout chunk; complete lines are classified as they arrive. */
  feed(chunk: string): void {
    if (this.fired) {
      return;
    }
    this.lineBuffer += chunk;
    let newline = this.lineBuffer.indexOf("\n");
    while (newline >= 0 && !this.fired) {
      const line = this.lineBuffer.slice(0, newline);
      this.lineBuffer = this.lineBuffer.slice(newline + 1);
      this.inspectLine(line);
      newline = this.lineBuffer.indexOf("\n");
    }
  }

  /** Stops the first-answer timer; call when the process ends. */
  dispose(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  private inspectLine(line: string): void {
    const text = line.trim();
    if (text === "") {
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // A line that is not JSON carries no signal; the stream may simply be broken here.
      return;
    }
    const verdict = classifyStallLine(parsed);
    if (verdict === "answer") {
      this.sawAnswer = true;
    } else if (verdict === "stall" && !this.sawAnswer) {
      // Only a reconnect line before the first answer marks the model silent.
      this.fire("stream_reconnect");
    }
  }

  private fire(reason: SurgeonStallReason): void {
    if (this.fired) {
      return;
    }
    this.fired = true;
    this.dispose();
    this.onStall(reason);
  }
}

/**
 * Wraps a command runner with the Surgeon's stall watchdog: stdout chunks feed the
 * answer watch, and the first stall signal aborts the run's signal, which SIGTERMs the
 * process (execFile's killSignal). The wrapped outcome carries stalled: true.
 */
export function withStallGuard(runner: CommandRunner, firstAnswerMs: number): CommandRunner {
  return async (file, args, options) => {
    const controller = new AbortController();
    let stalled = false;
    const onCallerAbort = () => controller.abort();
    if (options.signal !== undefined) {
      if (options.signal.aborted) {
        controller.abort();
      } else {
        options.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
    }
    const watch = new TirionAnswerWatch(firstAnswerMs, () => {
      stalled = true;
      controller.abort();
    });
    watch.arm();
    const forward = options.onStdoutChunk;
    try {
      const outcome = await runner(file, args, {
        ...options,
        signal: controller.signal,
        onStdoutChunk: (chunk: string) => {
          watch.feed(chunk);
          return forward?.(chunk);
        },
      });
      return stalled ? { ...outcome, stalled: true } : outcome;
    } finally {
      watch.dispose();
      options.signal?.removeEventListener("abort", onCallerAbort);
    }
  };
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
  const allowed = new Set([
    "PATH",
    "HOME",
    "NVIDIA_API_KEY",
    "NVIDIA_API_KEY_2",
    "GROQ_API_KEY",
    "TIRION_SETTINGS_PATH",
    // The Surgeon's prompts name these two so Tirion runs the patient's own
    // install and test commands; without them Tirion saw empty values.
    "LAZARUS_PATIENT_TEST_COMMAND",
    "LAZARUS_PATIENT_INSTALL_COMMAND",
  ]);
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && (allowed.has(name) || name.startsWith("TIRION_"))) {
      result[name] = value;
    }
  }
  return result;
}

/**
 * Copies only the variables the patient's install command is allowed to see:
 * PATH and HOME. The install scripts are the patient's own, so they never see
 * the model API keys Tirion gets.
 */
export function buildInstallEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const result: Record<string, string> = {};
  if (env.PATH !== undefined) {
    result.PATH = env.PATH;
  }
  if (env.HOME !== undefined) {
    result.HOME = env.HOME;
  }
  return result;
}

/** Builds the Tirion argv as separate words, including the answer artifact from the workflow. */
export function buildTirionArgs(
  job: Pick<Job, "tirionPrompt">,
  answerPath: string,
  model: string,
  profile: string,
  env: NodeJS.ProcessEnv = process.env,
  timeoutSeconds: number = readSurgeonTimeoutMinutes(env) * 60,
): string[] {
  if (model.trim() === "") {
    throw new Error("The Tirion Surgeon has no model to run");
  }
  return [
    "--prompt",
    job.tirionPrompt,
    "--build-provider-profile",
    profile,
    "--build-base-model",
    model,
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

/**
 * The failure reasons a retry prompt carries: the "- reason" lines that follow
 * the marker night.ts writes, up to the first line that is not such a line.
 */
function previousFailureReasons(prompt: string): string[] {
  const lines = prompt.split("\n");
  const marker = lines.indexOf(FAILURE_REASONS_MARKER);
  if (marker < 0) {
    return [];
  }
  const reasons: string[] = [];
  for (let index = marker + 1; index < lines.length; index += 1) {
    if (!lines[index].startsWith("- ")) {
      break;
    }
    reasons.push(lines[index]);
  }
  return reasons;
}

/**
 * Builds the prompt of a resumed try: the continue instruction, then the
 * failure reasons the retry prompt already carries, then the job's done
 * condition.
 */
export function buildResumePrompt(job: Pick<Job, "tirionPrompt" | "doneCondition">): string {
  const reasons = previousFailureReasons(job.tirionPrompt);
  const lines = [RESUME_PROMPT_INTRO];
  if (reasons.length > 0) {
    lines.push("", FAILURE_REASONS_MARKER, ...reasons);
  }
  lines.push("", `Done when: ${job.doneCondition}`);
  return lines.join("\n");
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
      outcome.promptedForInput === true || looksLikeInputPrompt(promptScanText(outcome.stdout, outcome.stderr));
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
  /** True when the stall watch killed this try: the model never answered. */
  stalled?: boolean;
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
  /** True when every configured model was silent and the try was killed. */
  stalled?: boolean;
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
  // The silence budget fails like the overall budget: before anything starts.
  const firstAnswerMs = readSurgeonFirstAnswerSeconds(env) * 1000;
  const quickFailMs = readSurgeonQuickFailSeconds(env) * 1000;
  const nowClock = options.now ?? ((): Date => new Date());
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
        executeTirionStep({
          job,
          worktreePath,
          answerPath,
          jsonlPath,
          env,
          timeoutMs,
          firstAnswerMs,
          quickFailMs,
          commandRunner: options.commandRunner ?? runTirionCommand,
          gitRunner: options.gitRunner ?? runGitCommand,
          logger,
          sessionStore: options.sessionStore,
          sessionStorePath:
            options.sessionStorePath ?? path.join(path.resolve(logger.runsDir), "state", "tirion-sessions.json"),
          stalledModelsPath: path.join(path.resolve(logger.runsDir), "state", "surgeon-stalled-models.json"),
          lastModelPath: path.join(path.resolve(logger.runsDir), "state", "surgeon-last-model.json"),
          benchedModelsPath: path.join(path.resolve(logger.runsDir), "state", "surgeon-benched-models.json"),
          workflowRunId: options.checkpoints?.runId,
          runId: options.checkpoints?.runId,
          attempt: options.attempt,
          nowMs: () => nowClock().getTime(),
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
    const reason = await readRunOutcomeReason(tirion.jsonlPath);
    const sanitizedReason = reason !== null ? sanitizeReason(reason) : null;
    const detail: Record<string, unknown> = {
      exitCode: tirion.exitCode,
      duration: tirion.duration,
      timedOut: tirion.timedOut,
      promptedForInput: tirion.promptedForInput,
      traceId: tirion.traceId ?? null,
    };
    if (sanitizedReason !== null) {
      detail.reason = sanitizedReason;
    }
    await logger.log({
      agent: "surgeon",
      event: "tirion.finished",
      job: job.id,
      detail,
    });
  }

  // Soft exit: non-zero exit without timeout or input prompt, but worktree has changes.
  // Commit the changes and continue to the Verifier.
  // Also applies when Tirion ran out of time (90% of budget) even if timedOut flag is false.
  const budgetMs = timeoutMs; // The budget for this try
  const ranOut = ranOutOfTime(tirion.exitCode, tirion.timedOut, tirion.stalled, tirion.promptedForInput, tirion.duration, budgetMs);
  if (!tirion.ok && !tirion.promptedForInput && (!tirion.timedOut || ranOut)) {
    const gitRunner = options.gitRunner ?? runGitCommand;
    const status = await gitRunner(["status", "--porcelain"], worktreePath);
    if (status.exitCode === 0 && status.stdout.trim() !== "") {
      const reason = await readRunOutcomeReason(tirion.jsonlPath);
      const sanitizedReason = reason !== null ? sanitizeReason(reason) : null;
      await logger.log({
        agent: "surgeon",
        event: "tirion.incomplete",
        job: job.id,
        detail: { exitCode: tirion.exitCode, reason: sanitizedReason },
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

  // Ran out of time with no changes: special reason for retry prompt.
  // Covers both timedOut flag and ranOutOfTime detection.
  if (tirion.timedOut || ranOut) {
    const gitRunner = options.gitRunner ?? runGitCommand;
    const status = await gitRunner(["status", "--porcelain"], worktreePath);
    if (status.exitCode === 0 && status.stdout.trim() === "") {
      const timedOutTirion = { ...tirion, error: "Tirion ran out of time before changing anything" };
      return toResult(job, timedOutTirion, "failed", null);
    }
    // Has changes: soft exit like non-zero with changes.
    const reason = await readRunOutcomeReason(tirion.jsonlPath);
    const sanitizedReason = reason !== null ? sanitizeReason(reason) : null;
    await logger.log({
      agent: "surgeon",
      event: "tirion.incomplete",
      job: job.id,
      detail: { exitCode: tirion.exitCode, reason: sanitizedReason },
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

  if (!tirion.ok) {
    // Preserve the special "all models silent" error
    if (tirion.stalled === true && tirion.error === ALL_MODELS_SILENT_REASON) {
      return toResult(job, tirion, "failed", null);
    }
    const reason = await readRunOutcomeReason(tirion.jsonlPath);
    const sanitizedReason = reason !== null ? sanitizeReason(reason) : undefined;
    const tirionWithReason = { ...tirion, error: tirionFailure(tirion.exitCode, tirion.timedOut, tirion.promptedForInput, tirion.error, sanitizedReason) };
    return toResult(job, tirionWithReason, "failed", null);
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
  /** The budget left for this one model, in milliseconds. */
  timeoutMs: number;
  /** Kill the try when no answer line arrives within this many milliseconds. */
  firstAnswerMs: number;
  /** The model this try runs with. */
  model: string;
  /** The provider profile for this model. */
  profile: string;
  commandRunner: CommandRunner;
  sessionStore?: SubagentSessionStore;
  sessionStorePath: string;
  workflowRunId?: string;
  attempt?: number;
  runId?: string;
  /** The remembered session this try continues, when a retry resumes one. */
  resumeSessionId?: string;
}

interface TirionExecution {
  detail: TirionStepResult;
  reused: boolean;
  /** The throttle signal found in Tirion's stderr or jsonl when the try failed. */
  throttleReason?: string;
}

interface ExecuteTirionStepOptions {
  job: Job;
  worktreePath: string;
  answerPath: string;
  /** The jsonl path for the single-model case; multi-model runs derive -mN names from it. */
  jsonlPath: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  firstAnswerMs: number;
  quickFailMs: number;
  commandRunner: CommandRunner;
  gitRunner: GitRunner;
  logger: JsonlLogger;
  sessionStore?: SubagentSessionStore;
  sessionStorePath: string;
  /** Where the night remembers the models that went silent. */
  stalledModelsPath: string;
  /** Where the night remembers the model each job's last Surgeon try ended on. */
  lastModelPath: string;
  /** Where the night remembers the models that failed fast and are benched. */
  benchedModelsPath: string;
  workflowRunId?: string;
  attempt?: number;
  runId?: string;
  nowMs: () => number;
}

/**
 * Runs the Tirion step across the model list. A model that goes silent is killed by the
 * stall watch, remembered for the rest of the night, cleaned out of the worktree and
 * replaced by the next model — all inside this one Surgeon try and its one budget. A
 * model that fails for any other reason ends the step as today.
 */
async function executeTirionStep(options: ExecuteTirionStepOptions): Promise<TirionExecution> {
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

  // Before the first Tirion run of the attempt, the patient's dependencies are
  // installed once when the worktree has a package.json and no node_modules.
  await prepareWorktreeInstall(options);

  const models = readSurgeonModels(options.env);
  const stalledModels = await loadStalledModels(options.stalledModelsPath, options.runId);
  const benchedCounts = await loadBenchedModels(options.benchedModelsPath, options.runId);
  const memory = await loadNightModelMemory(options.lastModelPath, options.runId);
  const isRetry = (options.attempt ?? 1) >= 2;
  const rememberedKey = isRetry ? memory.lastModels.get(options.job.id) : undefined;
  const rememberedSession = isRetry ? memory.sessions.get(options.job.id) : undefined;

  // A retry whose previous try ended with "time" continues that session on the
  // same profile and model, instead of moving to the next one. The worktree and
  // its uncommitted changes stay as they are for the resumed try.
  let resumeIndex = -1;
  let resumeSessionId = "";
  if (
    rememberedSession?.ended === "time" &&
    rememberedSession.sessionId !== undefined &&
    rememberedKey !== undefined
  ) {
    const index = models.findIndex((entry) => `${entry.profile}|${entry.model}` === rememberedKey);
    if (index >= 0) {
      resumeIndex = index;
      resumeSessionId = rememberedSession.sessionId;
    }
  }

  const firstUnskipped = models.findIndex((entry) => !isEntrySkipped(stalledModels, benchedCounts, entry));
  // When every model stalled or benched earlier tonight, the behaviour stays as
  // today: start at the top of the list and try them all, skipped or not.
  const allSkipped = firstUnskipped < 0;
  let startIndex = allSkipped ? 0 : firstUnskipped;
  if (resumeIndex >= 0) {
    startIndex = resumeIndex;
  } else if (isRetry && rememberedKey !== undefined) {
    // A retry must not repeat the model the try before it ended on: start after
    // that entry, going around the list, and skip stalled and benched models as
    // always. With one model, or nothing remembered, the start above already stands.
    const rememberedIndex = models.findIndex((entry) => `${entry.profile}|${entry.model}` === rememberedKey);
    if (rememberedIndex >= 0) {
      startIndex = nextUnskippedIndex(models, stalledModels, benchedCounts, rememberedIndex + 1);
    }
  }

  const stepStartedAt = options.nowMs();
  let budgetLeftMs = options.timeoutMs;
  let lastJsonlPath = options.jsonlPath;
  let lastTriedKey: string | undefined;
  let lastSession: JobSessionMemory | undefined;
  const jsonlDir = path.dirname(options.jsonlPath);
  const jsonlBase = path.parse(options.jsonlPath).name;
  try {
    // Every try can visit each model once: start at startIndex, go around the
    // list, and stop after models.length entries.
    for (let step = 0; step < models.length; step += 1) {
      if (budgetLeftMs <= 0) {
        break;
      }
      const index = (startIndex + step) % models.length;
      const entry = models[index];
      const isResumeTry = step === 0 && index === resumeIndex;
      if (!isResumeTry && !allSkipped && isEntrySkipped(stalledModels, benchedCounts, entry)) {
        // The night remembers this one going silent or benched: skip it without spending a try.
        continue;
      }
      lastTriedKey = `${entry.profile}|${entry.model}`;
      // The jsonl name keeps the model's position in the list, never the visit order.
      const modelJsonlPath =
        models.length > 1
          ? path.join(jsonlDir, `${jsonlBase}-m${index + 1}.jsonl`)
          : options.jsonlPath;
      lastJsonlPath = modelJsonlPath;
      // The budget this one try carries, for the "ran out of time" memory.
      const tryBudgetMs = budgetLeftMs;
      const modelStartedAt = options.nowMs();
      const execution = await executeTirion({
        job: options.job,
        worktreePath: options.worktreePath,
        answerPath: options.answerPath,
        jsonlPath: modelJsonlPath,
        env: options.env,
        timeoutMs: budgetLeftMs,
        firstAnswerMs: options.firstAnswerMs,
        model: entry.model,
        profile: entry.profile,
        commandRunner: options.commandRunner,
        sessionStore: options.sessionStore,
        sessionStorePath: options.sessionStorePath,
        workflowRunId: options.workflowRunId,
        attempt: options.attempt,
        runId: options.runId,
        ...(isResumeTry ? { resumeSessionId } : {}),
      });
      budgetLeftMs -= Math.max(0, options.nowMs() - modelStartedAt);
      // Remember this try's Tirion session and how it ended, next to the model.
      const sessionId = await readTirionSessionId(modelJsonlPath);
      lastSession = {
        ended:
          ranOutOfTime(
            execution.detail.exitCode,
            execution.detail.timedOut,
            execution.detail.stalled,
            execution.detail.promptedForInput,
            execution.detail.duration,
            tryBudgetMs,
          )
            ? "time"
            : "other",
        ...(sessionId !== null ? { sessionId } : {}),
      };
      if (execution.detail.ok) {
        return execution;
      }
      const afterSeconds = Math.max(0, Math.round((options.nowMs() - modelStartedAt) / 1000));
      // Quick failure: non-zero exit within quickFailMs, not timed out, no worktree changes.
      // Treat like a stall (try next model) but do not add to stalled list.
      const isQuickFailure =
        !execution.detail.stalled &&
        !execution.detail.timedOut &&
        execution.detail.exitCode !== 0 &&
        afterSeconds * 1000 <= options.quickFailMs;
      if (isQuickFailure) {
        const status = await options.gitRunner(["status", "--porcelain"], options.worktreePath);
        if (status.exitCode === 0 && status.stdout.trim() === "") {
          // The fast failure counts toward the night's bench: a model that fails
          // fast twice in one night, on any job, is benched for the rest of the
          // night like a stalled one, logged once.
          const entryKey = `${entry.profile}|${entry.model}`;
          const fastFailures = (benchedCounts.get(entryKey) ?? 0) + 1;
          benchedCounts.set(entryKey, fastFailures);
          await saveBenchedModels(options.benchedModelsPath, options.runId, benchedCounts);
          if (fastFailures === SURGEON_BENCH_THRESHOLD) {
            await options.logger.log({
              agent: "surgeon",
              event: "surgeon.model_benched",
              job: options.job.id,
              detail: { model: entry.model, profile: entry.profile, count: fastFailures },
            });
          }
          // A resumed run that failed fast is logged as a resume failure; any
          // other fast failure keeps today's event. Only log and continue if
          // this try has another model to ask.
          if (hasNextModel(models, stalledModels, benchedCounts, allSkipped, index, step + 1)) {
            await options.logger.log({
              agent: "surgeon",
              event: isResumeTry ? "surgeon.resume_failed" : "surgeon.model_failed_fast",
              job: options.job.id,
              detail: { model: entry.model, profile: entry.profile, afterSeconds, exitCode: execution.detail.exitCode },
            });
            await cleanStalledWorktree(options.gitRunner, options.worktreePath);
            continue;
          }
          // Every model is visited or skipped by now: return the actual failure.
          return execution;
        }
      }
      // Throttled run: the provider key or model is exhausted. Log it, clean the worktree
      // and try the next entry, but never remember it as stalled. Unless the try
      // already changed the worktree: that work is kept and returned, so the
      // night commits and verifies it instead of the next model cleaning it away.
      if (
        execution.throttleReason !== undefined &&
        hasNextModel(models, stalledModels, benchedCounts, allSkipped, index, step + 1) &&
        budgetLeftMs > options.firstAnswerMs
      ) {
        const status = await options.gitRunner(["status", "--porcelain"], options.worktreePath);
        if (status.exitCode === 0 && status.stdout.trim() !== "") {
          await options.logger.log({
            agent: "surgeon",
            event: "surgeon.kept_partial_work",
            job: options.job.id,
            detail: { model: entry.model, profile: entry.profile, afterSeconds, reason: execution.throttleReason },
          });
          return execution;
        }
        await options.logger.log({
          agent: "surgeon",
          event: "surgeon.model_throttled",
          job: options.job.id,
          detail: { model: entry.model, profile: entry.profile, afterSeconds, reason: execution.throttleReason },
        });
        await cleanStalledWorktree(options.gitRunner, options.worktreePath);
        continue;
      }
      if (execution.detail.stalled !== true) {
        return execution;
      }
      // The model was silent: remember it, log it, drop its remains and try the next model.
      stalledModels.add(`${entry.profile}|${entry.model}`);
      await saveStalledModels(options.stalledModelsPath, options.runId, stalledModels);
      await options.logger.log({
        agent: "surgeon",
        event: "surgeon.model_stalled",
        job: options.job.id,
        detail: {
          model: entry.model,
          profile: entry.profile,
          afterSeconds,
        },
      });
      await cleanStalledWorktree(options.gitRunner, options.worktreePath);
    }

    return {
      reused: false,
      detail: {
        ok: false,
        exitCode: 1,
        duration: Math.max(0, Math.round(options.nowMs() - stepStartedAt)),
        answerPath: options.answerPath,
        jsonlPath: lastJsonlPath,
        timedOut: false,
        promptedForInput: false,
        stalled: true,
        error: ALL_MODELS_SILENT_REASON,
      },
    };
  } finally {
    // The night remembers the model this try ended on, so a retry starts after
    // it, and the try's Tirion session with how it ended, so a retry can
    // continue a session that ran out of time.
    if (lastTriedKey !== undefined) {
      const saved = await loadNightModelMemory(options.lastModelPath, options.runId);
      saved.lastModels.set(options.job.id, lastTriedKey);
      if (lastSession !== undefined) {
        saved.sessions.set(options.job.id, lastSession);
      }
      await saveNightModelMemory(options.lastModelPath, options.runId, saved.lastModels, saved.sessions);
    }
  }
}

/**
 * The first model at or after `fromIndex` that the night's memory has not
 * stalled or benched, going around the list; when every model is skipped, the
 * top of the list, exactly where today's start lands.
 */
function nextUnskippedIndex(
  models: readonly SurgeonModelEntry[],
  stalledModels: ReadonlySet<string>,
  benchedCounts: ReadonlyMap<string, number>,
  fromIndex: number,
): number {
  for (let offset = 0; offset < models.length; offset += 1) {
    const index = (fromIndex + offset) % models.length;
    if (!isEntrySkipped(stalledModels, benchedCounts, models[index])) {
      return index;
    }
  }
  return 0;
}

/**
 * True when this try still has a model to ask: one it has not walked to yet,
 * going around the list from `index`, and that the night's memory has not
 * stalled or benched. `walked` is how many entries this try has visited so
 * far, the current one included. When every model is skipped, the plain rule
 * of today stands: any entry that is not the last one of the list.
 */
function hasNextModel(
  models: readonly SurgeonModelEntry[],
  stalledModels: ReadonlySet<string>,
  benchedCounts: ReadonlyMap<string, number>,
  allSkipped: boolean,
  index: number,
  walked: number,
): boolean {
  if (allSkipped) {
    return walked < models.length;
  }
  for (let offset = 1; offset <= models.length - walked; offset += 1) {
    if (!isEntrySkipped(stalledModels, benchedCounts, models[(index + offset) % models.length])) {
      return true;
    }
  }
  return false;
}

/** Executes one model's Tirion run through Omega's supervisor, with the stall watch around the process runner. */
async function executeTirion(options: ExecuteTirionOptions): Promise<TirionExecution> {
  const store = options.sessionStore ?? new FileSubagentSessionStore(options.sessionStorePath);
  // A resumed try continues the remembered session: the resume pair goes in
  // front of the usual arguments, and the prompt tells the model to make the
  // change now instead of investigating again.
  const prompt =
    options.resumeSessionId !== undefined ? buildResumePrompt(options.job) : options.job.tirionPrompt;
  const promptJob: Job = { ...options.job, tirionPrompt: prompt };
  const baseArgs = buildTirionArgs(
    promptJob,
    options.answerPath,
    options.model,
    options.profile,
    options.env,
    Math.ceil(options.timeoutMs / 1000),
  );
  const args =
    options.resumeSessionId !== undefined ? ["--resume", options.resumeSessionId, ...baseArgs] : baseArgs;
  const environment = buildTirionEnv(options.env);
  const sandbox = new ExecFileSandbox(
    options.worktreePath,
    environment,
    withStallGuard(options.commandRunner, options.firstAnswerMs),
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
      task: prompt,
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
        lazarusModel: options.model,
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
    const stalled = sandbox.lastOutcome?.stalled === true;
    const promptedForInput =
      sandbox.lastOutcome?.promptedForInput === true ||
      looksLikeInputPrompt(promptScanText(result?.stdout ?? "", result?.stderr ?? ""));
    const ok =
      !stalled &&
      finished.status === "succeeded" &&
      result?.status === "succeeded" &&
      exitCode === 0 &&
      !timedOut &&
      !promptedForInput;
    const duration = sandbox.lastOutcome?.duration ?? result?.durationMs ?? Math.round(performance.now() - started);
    await ensureAnswerFile(options.answerPath, sandbox.lastOutcome?.answer);
    let throttleReason: string | undefined;
    if (!ok && exitCode !== 0 && !stalled && !timedOut && !promptedForInput) {
      const jsonlText = await fs.readFile(options.jsonlPath, "utf8").catch(() => "");
      const detected = detectThrottleReason(`${result?.stderr ?? ""}\n${jsonlText}`);
      if (detected !== null) {
        throttleReason = detected;
      }
    }
    return {
      reused: false,
      throttleReason,
      detail: {
        ok,
        exitCode,
        duration,
        answerPath: options.answerPath,
        jsonlPath: options.jsonlPath,
        timedOut,
        promptedForInput,
        ...(stalled ? { stalled: true } : {}),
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

/**
 * The throttle signals that mean the provider is exhausted and the next model entry
 * should be tried: recovery_exhausted, throttled, rate limit, rate_limit, HTTP 429,
 * request-too-large or context-length errors such as HTTP 413.
 */
const THROTTLE_SIGNALS: ReadonlyArray<readonly [RegExp, string]> = [
  [/recovery_exhausted/i, "recovery_exhausted"],
  [/rate[\s_-]?limit/i, "rate_limit"],
  [/throttl/i, "throttled"],
  [/\b(?:HTTP|status(?:\s+code)?)\s*429\b|429\s+too\s+many\s+requests/i, "http_429"],
  [/\b(?:HTTP|status(?:\s+code)?)\s*413\b|request[\s_-]too[\s_-]large/i, "request_too_large"],
  [/context[\s_-]?(?:length|window)|maximum\s+context|prompt\s+is\s+too\s+long/i, "context_length"],
];

/** Returns the throttle reason found in Tirion's output, or null when there is none. */
export function detectThrottleReason(text: string): string | null {
  for (const [pattern, reason] of THROTTLE_SIGNALS) {
    if (pattern.test(text)) {
      return reason;
    }
  }
  return null;
}

/**
 * True when the night's memory says this entry stalled: an exact "profile|model" key,
 * or a plain model id from an older saved file, which stalls the model on every profile.
 */
function isEntryStalled(stalledModels: ReadonlySet<string>, entry: SurgeonModelEntry): boolean {
  return stalledModels.has(`${entry.profile}|${entry.model}`) || stalledModels.has(entry.model);
}

/** True when the night's bench memory has this entry failing fast often enough. */
function isEntryBenched(benchedCounts: ReadonlyMap<string, number>, entry: SurgeonModelEntry): boolean {
  return (benchedCounts.get(`${entry.profile}|${entry.model}`) ?? 0) >= SURGEON_BENCH_THRESHOLD;
}

/** True when the night's memory skips this entry: it stalled or it benched. */
function isEntrySkipped(
  stalledModels: ReadonlySet<string>,
  benchedCounts: ReadonlyMap<string, number>,
  entry: SurgeonModelEntry,
): boolean {
  return isEntryStalled(stalledModels, entry) || isEntryBenched(benchedCounts, entry);
}

/**
 * The night's memory of models that went silent: one small file under the runs state
 * directory, scoped to the night's run id so a new night starts clean. Entries are
 * "profile|model" keys; older files holding plain model ids still load, and a plain id
 * is treated as stalled on every profile.
 */
async function loadStalledModels(filePath: string, runId: string | undefined): Promise<Set<string>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return new Set();
    }
    const record = parsed as Record<string, unknown>;
    const storedRunId = typeof record.runId === "string" ? record.runId : null;
    if (storedRunId !== (runId ?? null) || !Array.isArray(record.models)) {
      return new Set();
    }
    return new Set(record.models.filter((model): model is string => typeof model === "string" && model !== ""));
  } catch {
    // A missing or unreadable file simply means no model has stalled yet.
    return new Set();
  }
}

async function saveStalledModels(
  filePath: string,
  runId: string | undefined,
  models: ReadonlySet<string>,
): Promise<void> {
  const file = { runId: runId ?? null, models: [...models] };
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(file)}\n`, "utf8");
}

/** One saved session entry: the ended way is required, the session id only when it fits the shape. */
function parseSessionMemory(value: unknown): JobSessionMemory | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const ended = record.ended;
  if (ended !== "time" && ended !== "other") {
    return undefined;
  }
  const sessionId = record.sessionId;
  if (typeof sessionId === "string" && SESSION_ID_PATTERN.test(sessionId)) {
    return { sessionId, ended };
  }
  return { ended };
}

/**
 * The night's memory of each job's last Surgeon try: one small file under the
 * runs state directory, scoped to the night's run id. It remembers the model
 * the try ended on, so a retry starts after it, and the try's Tirion session
 * with how it ended, so a retry can continue a session that ran out of time.
 * A missing or foreign file simply means nothing is remembered.
 */
interface NightModelMemory {
  lastModels: Map<string, string>;
  sessions: Map<string, JobSessionMemory>;
}

async function loadNightModelMemory(filePath: string, runId: string | undefined): Promise<NightModelMemory> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return { lastModels: new Map(), sessions: new Map() };
    }
    const record = parsed as Record<string, unknown>;
    const storedRunId = typeof record.runId === "string" ? record.runId : null;
    if (storedRunId !== (runId ?? null)) {
      return { lastModels: new Map(), sessions: new Map() };
    }
    const lastModels = new Map<string, string>();
    if (typeof record.lastModels === "object" && record.lastModels !== null) {
      for (const [jobId, model] of Object.entries(record.lastModels as Record<string, unknown>)) {
        if (typeof model === "string" && model !== "") {
          lastModels.set(jobId, model);
        }
      }
    }
    const sessions = new Map<string, JobSessionMemory>();
    if (typeof record.sessions === "object" && record.sessions !== null) {
      for (const [jobId, value] of Object.entries(record.sessions as Record<string, unknown>)) {
        const session = parseSessionMemory(value);
        if (session !== undefined) {
          sessions.set(jobId, session);
        }
      }
    }
    return { lastModels, sessions };
  } catch {
    // A missing or unreadable file simply means nothing is remembered yet.
    return { lastModels: new Map(), sessions: new Map() };
  }
}

async function saveNightModelMemory(
  filePath: string,
  runId: string | undefined,
  lastModels: ReadonlyMap<string, string>,
  sessions: ReadonlyMap<string, JobSessionMemory>,
): Promise<void> {
  const sessionEntries: Record<string, unknown> = {};
  for (const [jobId, session] of sessions) {
    sessionEntries[jobId] = {
      ended: session.ended,
      ...(session.sessionId !== undefined ? { sessionId: session.sessionId } : {}),
    };
  }
  const file = {
    runId: runId ?? null,
    lastModels: Object.fromEntries(lastModels),
    sessions: sessionEntries,
  };
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(file)}\n`, "utf8");
}

/**
 * The night's memory of models that failed fast: one small file under the runs
 * state directory, scoped to the night's run id, mapping each "profile|model"
 * key to how many times it failed fast that night. A model that reached the
 * bench threshold is skipped for the rest of the night, like a stalled one. A
 * missing, foreign or corrupt file simply means nothing is benched.
 */
async function loadBenchedModels(filePath: string, runId: string | undefined): Promise<Map<string, number>> {
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return new Map();
    }
    const record = parsed as Record<string, unknown>;
    const storedRunId = typeof record.runId === "string" ? record.runId : null;
    if (storedRunId !== (runId ?? null) || typeof record.counts !== "object" || record.counts === null) {
      return new Map();
    }
    const counts = new Map<string, number>();
    for (const [key, value] of Object.entries(record.counts as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isInteger(value) && value > 0) {
        counts.set(key, value);
      }
    }
    return counts;
  } catch {
    // A missing or unreadable file simply means no model has benched yet.
    return new Map();
  }
}

async function saveBenchedModels(
  filePath: string,
  runId: string | undefined,
  counts: ReadonlyMap<string, number>,
): Promise<void> {
  const file = { runId: runId ?? null, counts: Object.fromEntries(counts) };
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(file)}\n`, "utf8");
}

/**
 * Reads the Tirion session id from one try's jsonl: the session_id of its
 * "stream_header" line, only when it matches the sess_ shape. Null when the
 * file is missing or unreadable, carries no stream_header, or no session id
 * that fits.
 */
export async function readTirionSessionId(jsonlPath: string): Promise<string | null> {
  let content: string;
  try {
    content = await fs.readFile(jsonlPath, "utf8");
  } catch {
    return null;
  }
  for (const line of content.split("\n")) {
    const text = line.trim();
    if (text === "" || !text.startsWith("{")) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      // A line that is not JSON carries no session; the stream may simply be broken here.
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    if (record.type !== "stream_header") {
      continue;
    }
    const data = record.data;
    const sessionId =
      typeof data === "object" && data !== null ? (data as Record<string, unknown>).session_id : undefined;
    if (typeof sessionId === "string" && SESSION_ID_PATTERN.test(sessionId)) {
      return sessionId;
    }
  }
  return null;
}

/** True when the path exists, file or directory. */
async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Before the first Tirion run of the attempt, runs the patient's install
 * command once when the worktree has a package.json and no node_modules, so
 * Tirion starts with everything installed. The install goes through the same
 * injected command runner as Tirion. A failed install only logs; Tirion still
 * runs.
 */
async function prepareWorktreeInstall(options: ExecuteTirionStepOptions): Promise<void> {
  if (!(await pathExists(path.join(options.worktreePath, "package.json")))) {
    return;
  }
  if (await pathExists(path.join(options.worktreePath, "node_modules"))) {
    return;
  }
  const hasLockfile = await pathExists(path.join(options.worktreePath, "package-lock.json"));
  const install = patientInstallCommand(options.env, hasLockfile);
  const started = performance.now();
  const outcome = await options.commandRunner(install.file, install.args, {
    cwd: options.worktreePath,
    env: buildInstallEnv(options.env),
    inheritEnv: false,
    shell: false,
    timeoutMs: options.timeoutMs,
  });
  const seconds = Math.max(0, Math.round((performance.now() - started) / 1000));
  await options.logger.log({
    agent: "surgeon",
    event: "surgeon.prepared",
    job: options.job.id,
    detail: { command: install.command, exitCode: outcome.exitCode ?? 1, ok: outcome.exitCode === 0, seconds },
  });
}

/** Drops everything the stalled try left behind: tracked edits and untracked files. */
async function cleanStalledWorktree(gitRunner: GitRunner, worktreePath: string): Promise<void> {
  assertGitOk(await gitRunner(["checkout", "--", "."], worktreePath), "git checkout");
  assertGitOk(await gitRunner(["clean", "-fd"], worktreePath), "git clean");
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
    ...(tirion.stalled ? { stalled: true } : {}),
    ...(tirion.error !== undefined && status === "failed" ? { error: tirion.error } : {}),
  };
}

/**
 * Sanitizes a reason string for use in error messages and log details:
 * - one line (newlines replaced with spaces)
 * - URLs replaced by [link]
 * - keys/tokens replaced by [hidden]
 * - cut to 200 characters
 */
export function sanitizeReason(reason: string): string {
  // One line: replace newlines with spaces
  let cleaned = reason.replace(/\r?\n/g, " ").trim();
  // URLs replaced by [link]
  cleaned = cleaned.replace(/https?:\/\/[^\s]+/g, "[link]");
  // Keys/tokens: nvapi-, ghp_, github_pat_, sk-, AKIA, or 32+ alphanumeric
  cleaned = cleaned.replace(/(nvapi-[^\s]+|ghp_[^\s]+|github_pat_[^\s]+|sk-[^\s]+|AKIA[^\s]+|[A-Za-z0-9]{32,})/g, "[hidden]");
  // Cut to 200 characters
  if (cleaned.length > 200) {
    cleaned = cleaned.slice(0, 200);
  }
  return cleaned;
}

/**
 * Determines if a Tirion try "ran out of time" based on its outcome.
 * This catches cases where Tirion stops itself at its own --timeout
 * (so the Surgeon's timedOut flag is not set).
 * A try ran out of time when:
 * - It exited with non-zero code
 * - It was not stalled (model was answering)
 * - It was not prompted for input
 * - Its duration is at least 90% of the try's budget
 * - OR the Surgeon's timedOut flag is true
 */
export function ranOutOfTime(
  exitCode: number | null,
  timedOut: boolean,
  stalled: boolean | undefined,
  promptedForInput: boolean,
  durationMs: number,
  budgetMs: number,
): boolean {
  if (timedOut) {
    return true;
  }
  if (exitCode === 0 || exitCode === null) {
    return false;
  }
  if (stalled === true) {
    return false;
  }
  if (promptedForInput) {
    return false;
  }
  // 90% of the budget
  const threshold = budgetMs * 0.9;
  return durationMs >= threshold;
}

export function tirionFailure(
  exitCode: number,
  timedOut: boolean,
  prompted: boolean,
  fallback?: string,
  reason?: string | null,
): string {
  if (timedOut) {
    return "Tirion timed out";
  }
  if (prompted) {
    return "Tirion requested interactive input";
  }
  if (exitCode !== 0) {
    const base = `Tirion exited with code ${exitCode}`;
    if (reason !== undefined && reason !== null && reason !== "") {
      return `${base}: ${reason}`;
    }
    return base;
  }
  return fallback ?? "Tirion did not succeed";
}

export async function ensureTirionArtifacts(answerPath: string, jsonlPath: string): Promise<void> {
  await fs.mkdir(path.dirname(answerPath), { recursive: true });
  await fs.writeFile(jsonlPath, "", { encoding: "utf8", flag: "a" });
  await ensureAnswerFile(answerPath);
}

export async function ensureAnswerFile(answerPath: string, answer = ""): Promise<void> {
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
export async function readRunOutcomeReason(jsonlPath: string): Promise<string | null> {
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

/** Reads the Surgeon's answer file; tests inject a fake reader instead of touching disk. */
export type AnswerFileReader = (answerPath: string) => Promise<string>;

const NO_SAFE_FIX_PREFIX = "no safe fix:";

/** Leading markdown wrappers: a list marker ("- ", "* ", "1. ") or a block quote ("> "). */
const NO_SAFE_FIX_MARKER = /^(?:[-*]\s+|\d+\.\s+|>\s?)/;

/** Surrounding emphasis or code wrappers, longest first so "**" is not read as "*". */
const NO_SAFE_FIX_WRAPPERS = ["**", "__", "*", "`"] as const;

/**
 * Removes the markdown wrappers a "no safe fix:" line may carry: leading list markers,
 * a leading "> ", and surrounding **, __, * or ` pairs, in any order, then trims.
 */
function stripNoSafeFixWrappers(line: string): string {
  let text = line.trim();
  let stripped = true;
  while (stripped) {
    stripped = false;
    const marker = NO_SAFE_FIX_MARKER.exec(text);
    if (marker !== null) {
      text = text.slice(marker[0].length).trim();
      stripped = true;
    }
    const wrapper = NO_SAFE_FIX_WRAPPERS.find(
      (pair) => text.length >= pair.length * 2 && text.startsWith(pair) && text.endsWith(pair),
    );
    if (wrapper !== undefined) {
      text = text.slice(wrapper.length, -wrapper.length).trim();
      stripped = true;
    }
  }
  return text;
}

/**
 * Reads the Surgeon's answer file and returns the first line whose text starts with
 * "no safe fix:" (case-insensitive), trimmed. The line may be wrapped in markdown:
 * leading list markers ("- ", "* ", "1. "), a leading "> ", and surrounding **, __,
 * * or ` pairs are removed before the check, so a wrapped refusal counts while a
 * mid-sentence mention does not. Returns null when no line matches or the file
 * cannot be read.
 */
export async function readNoSafeFixLine(
  answerPath: string,
  reader: AnswerFileReader = (answerPathToRead) => fs.readFile(answerPathToRead, "utf8"),
): Promise<string | null> {
  let content: string;
  try {
    content = await reader(answerPath);
  } catch {
    return null;
  }
  for (const line of content.split("\n")) {
    const candidate = stripNoSafeFixWrappers(line);
    if (candidate.toLowerCase().startsWith(NO_SAFE_FIX_PREFIX)) {
      return candidate;
    }
  }
  return null;
}
