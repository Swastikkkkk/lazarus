import { execFile, type ExecFileOptions } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import type { CheckpointStore } from "../state/checkpoint-store.js";
import { runGitCommand, type GitRunner } from "./surgeon.js";
import { tracedCall } from "../tracing.js";
import type { Job } from "./planner.js";
import type { VerificationResult } from "./verifier.js";

export const GATE_AGENT = "gate";
export const MERGE_AGENT = "merge";
export const GATE_POLL_INTERVAL_MS = 15_000;
export const GATE_TIMEOUT_MS = 20 * 60 * 1000;

export interface CommandOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
}

export interface ScannerCommandOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  inheritEnv: false;
  shell: false;
}

/** The scanner runner is injected so tests never start sonar-scanner. */
export type ScannerCommandRunner = (
  file: string,
  args: readonly string[],
  options: ScannerCommandOptions,
) => Promise<CommandOutcome>;

export interface GateCondition {
  status?: string;
  metricKey?: string;
  metricName?: string;
  comparator?: string;
  period?: string;
  actualValue?: string;
  errorThreshold?: string;
  error?: string;
}

export interface GateResult {
  jobId: string;
  branch: string;
  status: string;
  projectStatus: string | null;
  passed: boolean;
  conditions: GateCondition[];
  failingConditions: GateCondition[];
  analysisUrl: string | null;
  reasons: string[];
  /** The trace id of the traced Sonar poll; absent when no poll ran or tracing recorded none. */
  traceId?: string | null;
}

export interface GateOptions {
  job: Job;
  branch?: string;
  /** Defaults to workspace/worktrees/<job-id>. */
  worktreePath?: string;
  workspaceDir?: string;
  env?: NodeJS.ProcessEnv;
  runner?: ScannerCommandRunner;
  fetchImpl?: typeof fetch;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  baseUrl?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** Night-runner attempt (1 or 2), used to isolate this attempt's durable result. */
  attempt?: number;
}

export interface MergeResult {
  jobId: string;
  branch: string;
  commitSha: string;
  status: "merged" | "already_merged" | "failed";
  passed: boolean;
  merged: boolean;
  alreadyMerged: boolean;
  pushed: boolean;
  reasons: string[];
}

export interface MergeOptions {
  job: Job;
  verification: VerificationResult;
  gate: GateResult;
  commitSha: string;
  branch?: string;
  targetBranch: string;
  /** Defaults to workspace/target. */
  targetPath?: string;
  workspaceDir?: string;
  env?: NodeJS.ProcessEnv;
  gitRunner?: GitRunner;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  /** Night-runner attempt (1 or 2), used to isolate this attempt's durable result. */
  attempt?: number;
}

/** Builds scanner arguments. The token is deliberately not an argument. */
export function buildSonarScannerArgs(options: {
  projectKey: string;
  organization: string;
  branch: string;
  coverageExclusions?: string;
  lcovReportPath?: string;
}): string[] {
  const args = [
    `-Dsonar.projectKey=${options.projectKey}`,
    `-Dsonar.organization=${options.organization}`,
    `-Dsonar.branch.name=${options.branch}`,
  ];
  if (options.coverageExclusions !== undefined && options.coverageExclusions.trim() !== "") {
    args.push(`-Dsonar.coverage.exclusions=${options.coverageExclusions}`);
  }
  if (options.lcovReportPath !== undefined && options.lcovReportPath.trim() !== "") {
    args.push(`-Dsonar.javascript.lcov.reportPaths=${options.lcovReportPath}`);
  }
  return args;
}

/**
 * Runs the SonarQube Cloud analysis and waits for its branch quality gate.
 * Only an explicit OK project status passes; every HTTP error is retried.
 */
export async function runGate(options: GateOptions): Promise<GateResult> {
  const { job, logger, checkpoints } = options;
  const branch = options.branch ?? job.branch;
  const env = options.env ?? process.env;
  const workspaceDir = options.workspaceDir ?? "workspace";
  const worktreePath = path.resolve(options.worktreePath ?? path.join(workspaceDir, "worktrees", job.id));
  const checkpointStep = options.attempt === undefined ? job.id : `${job.id}:attempt:${options.attempt}`;
  const previous = await findCheckpoint(checkpoints, GATE_AGENT, checkpointStep);
  if (previous?.status === "done" && isGateResult(previous.detail)) {
    return previous.detail;
  }
  const previousFailure = previous?.status === "failed";
  await checkpoints?.markStep(GATE_AGENT, checkpointStep, "running");

  const token = env.SONAR_TOKEN?.trim();
  const organization = env.SONAR_ORGANIZATION?.trim();
  const projectKey = env.SONAR_PROJECT_KEY_PATIENT?.trim();
  const missing = [
    ["SONAR_TOKEN", token],
    ["SONAR_ORGANIZATION", organization],
    ["SONAR_PROJECT_KEY_PATIENT", projectKey],
  ].filter(([, value]) => value === undefined || value === "").map(([name]) => name);
  if (missing.length > 0) {
    return finishGate({
      options,
      jobId: job.id,
      branch,
      status: "MISSING_CONFIG",
      projectStatus: null,
      conditions: [],
      failingConditions: [],
      analysisUrl: null,
      reasons: [`missing SonarQube configuration: ${missing.join(", ")}`],
      previousFailure,
      traceId: null,
    });
  }

  const coverageExclusions = await readCoverageExclusions(worktreePath);
  const lcovReportPath = await findLcovReport(worktreePath);
  const args = buildSonarScannerArgs({
    projectKey: projectKey!,
    organization: organization!,
    branch,
    ...(coverageExclusions === undefined ? {} : { coverageExclusions }),
    ...(lcovReportPath === undefined ? {} : { lcovReportPath }),
  });
  const runner = options.runner ?? runScannerCommand;
  let scanner: CommandOutcome;
  try {
    scanner = await runner("sonar-scanner", args, {
      cwd: worktreePath,
      env: { ...env, SONAR_TOKEN: token },
      inheritEnv: false,
      shell: false,
    });
  } catch (error) {
    scanner = { exitCode: null, stdout: "", stderr: describe(error) };
  }
  if (scanner.exitCode !== 0) {
    return finishGate({
      options,
      jobId: job.id,
      branch,
      status: "SCANNER_ERROR",
      projectStatus: null,
      conditions: [],
      failingConditions: [],
      analysisUrl: extractAnalysisUrl(scanner.stdout, projectKey!, branch, options.baseUrl),
      reasons: [`sonar-scanner exited with code ${scanner.exitCode}: ${redact(scanner.stderr, token!)}`.trim()],
      previousFailure,
      traceId: null,
    });
  }

  const analysisUrl = extractAnalysisUrl(scanner.stdout, projectKey!, branch, options.baseUrl);
  const poll = await tracedCall("gate.sonar-poll", () =>
    pollQualityGate({
      projectKey: projectKey!,
      branch,
      token: token!,
      fetchImpl: options.fetchImpl ?? globalThis.fetch,
      baseUrl: options.baseUrl,
      pollIntervalMs: options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS,
      timeoutMs: options.timeoutMs ?? GATE_TIMEOUT_MS,
      now: options.now,
      sleep: options.sleep,
    }),
  );
  return finishGate({
    options,
    jobId: job.id,
    branch,
    status: poll.value.status,
    projectStatus: poll.value.projectStatus,
    conditions: poll.value.conditions,
    failingConditions: poll.value.failingConditions,
    analysisUrl: poll.value.analysisUrl ?? analysisUrl,
    reasons: poll.value.reasons,
    previousFailure,
    traceId: poll.traceId,
  });
}

export const runQualityGate = runGate;

export interface QualityGatePollOptions {
  projectKey: string;
  branch: string;
  token: string;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

export interface QualityGatePollResult {
  status: string;
  projectStatus: string | null;
  conditions: GateCondition[];
  failingConditions: GateCondition[];
  analysisUrl: string | null;
  reasons: string[];
}

/** Polls the SonarQube Cloud quality-gate status until it settles or times out. */
export async function pollQualityGate(options: QualityGatePollOptions): Promise<QualityGatePollResult> {
  const interval = options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS;
  const timeout = options.timeoutMs ?? GATE_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const baseUrl = (options.baseUrl ?? "https://sonarcloud.io").replace(/\/$/, "");
  const url = new URL(`${baseUrl}/api/qualitygates/project_status`);
  url.searchParams.set("projectKey", options.projectKey);
  url.searchParams.set("branch", options.branch);
  const started = now();
  let lastError = "quality gate status was not returned";
  let attempts = 0;

  while (now() - started < timeout) {
    attempts += 1;
    try {
      const response = await options.fetchImpl(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${options.token}` },
      });
      if (!response.ok) {
        lastError = `quality gate status request failed with HTTP ${response.status}`;
      } else {
        const payload = (await response.json()) as {
          projectStatus?: { status?: unknown; conditions?: unknown };
        };
        const projectStatus = payload.projectStatus;
        const status = typeof projectStatus?.status === "string" ? projectStatus.status : null;
        const rawConditions = Array.isArray(projectStatus?.conditions)
          ? (projectStatus.conditions as Array<Record<string, unknown>>)
          : [];
        const conditions: GateCondition[] = rawConditions.map((c) => ({
          status: typeof c.status === "string" ? c.status : undefined,
          metricKey: typeof c.metricKey === "string" ? c.metricKey : undefined,
          metricName: typeof c.metricName === "string" ? c.metricName : undefined,
          comparator: typeof c.comparator === "string" ? c.comparator : undefined,
          period: typeof c.period === "string" ? c.period : undefined,
          actualValue: typeof c.actualValue === "string" ? c.actualValue : undefined,
          errorThreshold: typeof c.errorThreshold === "string" ? c.errorThreshold : undefined,
          error: typeof c.error === "string" ? c.error : undefined,
        }));
        const failingConditions = conditions.filter(
          (condition) => typeof condition.status === "string" && condition.status !== "OK",
        );
        if (status === "OK") {
          return {
            status,
            projectStatus: status,
            conditions,
            failingConditions,
            analysisUrl: null,
            reasons: [],
          };
        }
        if (status === "ERROR") {
          const details = failingConditions
            .map((condition) => condition.error)
            .filter((error): error is string => typeof error === "string" && error !== "");
          return {
            status,
            projectStatus: status,
            conditions,
            failingConditions,
            analysisUrl: null,
            reasons: details.length > 0 ? details : ["SonarQube quality gate failed"],
          };
        }
        if (status === "PENDING") {
          lastError = "SonarQube quality gate is still pending";
        } else {
          return {
            status: status ?? "INVALID_RESPONSE",
            projectStatus: status,
            conditions,
            failingConditions,
            analysisUrl: null,
            reasons: ["SonarQube returned an invalid quality gate status"],
          };
        }
      }
    } catch (error) {
      lastError = `quality gate status request failed: ${describe(error)}`;
    }

    const remaining = timeout - (now() - started);
    if (remaining <= 0) {
      break;
    }
    await sleep(Math.min(interval, remaining));
  }

  return {
    status: "TIMEOUT",
    projectStatus: null,
    conditions: [],
    failingConditions: [],
    analysisUrl: null,
    reasons: [
      `SonarQube quality gate did not settle within ${Math.round(timeout / 60_000)} minutes after ${attempts} attempts: ${lastError}`,
    ],
  };
}

async function finishGate(input: {
  options: GateOptions;
  jobId: string;
  branch: string;
  status: string;
  projectStatus: string | null;
  conditions: GateCondition[];
  failingConditions: GateCondition[];
  analysisUrl: string | null;
  reasons: string[];
  previousFailure: boolean;
  traceId: string | null;
}): Promise<GateResult> {
  const passed = input.status === "OK";
  const result: GateResult = {
    jobId: input.jobId,
    branch: input.branch,
    status: input.status,
    projectStatus: input.projectStatus,
    passed,
    conditions: input.conditions,
    failingConditions: input.failingConditions,
    analysisUrl: input.analysisUrl,
    reasons: input.reasons,
    ...(input.traceId === null ? {} : { traceId: input.traceId }),
  };
  await input.options.logger?.log({
    agent: GATE_AGENT,
    event: "gate.result",
    job: input.jobId,
    detail: result,
  });
  if (!passed) {
    await input.options.logger?.log({
      agent: GATE_AGENT,
      event: "job.rejected",
      job: input.jobId,
      detail: { stage: "gate", reasons: result.reasons },
    });
    if (input.previousFailure) {
      await input.options.logger?.log({
        agent: GATE_AGENT,
        event: "job.needs_human",
        job: input.jobId,
        detail: { reason: "gate failed twice", reasons: result.reasons },
      });
    }
  }
  await input.options.checkpoints?.markStep(
    GATE_AGENT,
    input.options.attempt === undefined ? input.jobId : `${input.jobId}:attempt:${input.options.attempt}`,
    passed ? "done" : "failed",
    undefined,
    result,
  );
  return result;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** Default scanner runner: execFile without a shell, without the host environment. */
export function runScannerCommand(
  file: string,
  args: readonly string[],
  options: ScannerCommandOptions,
): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    const execOptions: ExecFileOptions & { inheritEnv: false } = {
      cwd: options.cwd,
      env: options.env,
      inheritEnv: false,
      shell: false,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    };
    execFile(file, [...args], execOptions, (error, stdout, stderr) => {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      resolve({
        exitCode: error === null ? 0 : typeof code === "number" ? code : null,
        stdout: typeof stdout === "string" ? stdout : String(stdout),
        stderr: typeof stderr === "string" ? stderr : String(stderr),
      });
    });
  });
}

/**
 * Reads sonar.coverage.exclusions from the patient's own
 * sonar-project.properties. The Gate never invents exclusions of its own:
 * when the patient configures none, none is passed to the scanner.
 */
/** The coverage report passed to the scanner, relative to the worktree, when it exists. */
async function findLcovReport(worktreePath: string): Promise<string | undefined> {
  try {
    await fs.access(path.join(worktreePath, "coverage", "lcov.info"));
    return "coverage/lcov.info";
  } catch {
    return undefined;
  }
}

async function readCoverageExclusions(worktreePath: string): Promise<string | undefined> {
  let text: string;
  try {
    text = await fs.readFile(path.join(worktreePath, "sonar-project.properties"), "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("sonar.coverage.exclusions=")) {
      const value = trimmed.slice("sonar.coverage.exclusions=".length).trim();
      return value === "" ? undefined : value;
    }
  }
  return undefined;
}

/**
 * Best-effort analysis link: the dashboard URL for the analyzed branch. A
 * dashboard link printed by the scanner wins; otherwise the link is built
 * from the project key and branch.
 */
export function extractAnalysisUrl(
  scannerOutput: string,
  projectKey: string,
  branch: string,
  baseUrl?: string,
): string | null {
  const fromScanner = /https:\/\/\S+\/dashboard\?id=[^\s"']*/.exec(scannerOutput)?.[0];
  if (fromScanner !== undefined) {
    return fromScanner;
  }
  const configuredBase = baseUrl ?? "https://sonarcloud.io";
  let baseEnd = configuredBase.length;
  while (baseEnd > 0 && configuredBase[baseEnd - 1] === "/") {
    baseEnd--;
  }
  const base = configuredBase.slice(0, baseEnd);
  const params = new URLSearchParams({ id: projectKey, branch });
  return `${base}/dashboard?${params.toString()}`;
}

/** Replaces the SonarQube token in any text before the text reaches a log. */
export function redact(text: string, token: string): string {
  if (token === "") {
    return text;
  }
  return text.split(token).join("***");
}

/**
 * Finds one step record. The Verifier keys its records jobId=<agent>,
 * step=<job id>; the Gate and the merge follow that same convention.
 */
async function findCheckpoint(
  checkpoints: CheckpointStore | undefined,
  jobId: string,
  step: string,
): Promise<{ status: string; detail?: unknown } | undefined> {
  if (checkpoints === undefined) {
    return undefined;
  }
  const records = await checkpoints.load();
  return records.find((record) => record.jobId === jobId && record.step === step);
}

function isGateResult(value: unknown): value is GateResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { jobId?: unknown }).jobId === "string" &&
    typeof (value as { status?: unknown }).status === "string" &&
    typeof (value as { passed?: unknown }).passed === "boolean"
  );
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Merges a verified, gate-passed job branch into the target branch with
 * --no-ff, then pushes the target branch when PUSH_PATIENT is "true".
 * Never force-pushes: a conflicting merge is aborted and the job fails.
 */
export async function mergeJob(options: MergeOptions): Promise<MergeResult> {
  const { job, verification, gate, logger, checkpoints } = options;
  const branch = options.branch ?? job.branch;
  const targetBranch = options.targetBranch;
  const env = options.env ?? process.env;
  const targetPath = path.resolve(
    options.targetPath ?? path.join(options.workspaceDir ?? "workspace", "target"),
  );
  const git = options.gitRunner ?? runGitCommand;
  const token = env.SONAR_TOKEN?.trim() ?? "";

  const checkpointStep = options.attempt === undefined ? job.id : `${job.id}:attempt:${options.attempt}`;
  const previous = await findCheckpoint(checkpoints, MERGE_AGENT, checkpointStep);
  if (previous?.status === "done" && isFinishedMerge(previous.detail)) {
    return previous.detail;
  }

  // A failed verification or gate was already logged as job.rejected with its
  // reasons by the Verifier or the Gate; the merge only refuses to run. No
  // retry here: the Planner decides what happens to the job next.
  if (!verification.passed || !gate.passed) {
    return failedMerge(job.id, branch, options.commitSha, [
      ...(!verification.passed ? ["verification did not pass", ...verification.reasons] : []),
      ...(!gate.passed ? ["quality gate did not pass", ...gate.reasons] : []),
    ]);
  }

  await checkpoints?.markStep(MERGE_AGENT, checkpointStep, "running", options.commitSha);

  const fail = async (reason: string): Promise<MergeResult> => {
    const result = failedMerge(job.id, branch, options.commitSha, [reason]);
    await logger?.log({
      agent: MERGE_AGENT,
      event: "job.rejected",
      job: job.id,
      detail: { stage: "merge", reasons: result.reasons },
    });
    await checkpoints?.markStep(MERGE_AGENT, checkpointStep, "failed", options.commitSha, result);
    return result;
  };

  // Resume safety: never merge a job twice. A commit that is already an
  // ancestor of the target branch needs no second merge.
  const ancestor = await git(["merge-base", "--is-ancestor", options.commitSha, targetBranch], targetPath);
  if (ancestor.exitCode !== 0 && ancestor.exitCode !== 1) {
    return fail(
      `could not check whether ${options.commitSha} is already on ${targetBranch}: ${redact(ancestor.stderr, token).trim()}`,
    );
  }
  const alreadyMerged = ancestor.exitCode === 0;

  if (!alreadyMerged) {
    const message = `merge job ${job.id}: ${job.title} (gate passed)`;
    const merge = await git(["merge", "--no-ff", branch, "-m", message], targetPath);
    if (merge.exitCode !== 0) {
      // Abort the conflicted merge; the job branch stays for the record.
      await git(["merge", "--abort"], targetPath);
      return fail(`git merge exited with code ${merge.exitCode}: ${redact(merge.stderr, token).trim()}`);
    }
  }

  const result: MergeResult = {
    jobId: job.id,
    branch,
    commitSha: options.commitSha,
    status: alreadyMerged ? "already_merged" : "merged",
    passed: true,
    merged: !alreadyMerged,
    alreadyMerged,
    pushed: false,
    reasons: [],
  };

  if (env.PUSH_PATIENT?.trim() === "true") {
    const push = await git(["push", "origin", targetBranch], targetPath);
    if (push.exitCode === 0) {
      result.pushed = true;
    } else {
      // The merge stands; the failed push is reported instead of retried here.
      result.reasons = [
        `git push origin ${targetBranch} exited with code ${push.exitCode}: ${redact(push.stderr, token).trim()}`,
      ];
    }
  }

  await logger?.log({ agent: MERGE_AGENT, event: "job.merged", job: job.id, detail: result });
  await checkpoints?.markStep(MERGE_AGENT, checkpointStep, "done", options.commitSha, result);
  return result;
}

function failedMerge(jobId: string, branch: string, commitSha: string, reasons: string[]): MergeResult {
  return {
    jobId,
    branch,
    commitSha,
    status: "failed",
    passed: false,
    merged: false,
    alreadyMerged: false,
    pushed: false,
    reasons,
  };
}

/** Only a finished merge resumes as done; a failed one is the caller's decision. */
function isFinishedMerge(value: unknown): value is MergeResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { jobId?: unknown }).jobId === "string" &&
    ((value as { status?: unknown }).status === "merged" ||
      (value as { status?: unknown }).status === "already_merged")
  );
}
