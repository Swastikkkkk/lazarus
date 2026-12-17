import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import type { CheckpointStore } from "../state/checkpoint-store.js";
import { runGitCommand, type GitOutcome, type GitRunner } from "./surgeon.js";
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
  actual?: string;
  expected?: string;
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
}

/** Builds scanner arguments. The token is deliberately not an argument. */
export function buildSonarScannerArgs(options: {
  projectKey: string;
  organization: string;
  branch: string;
  coverageExclusions?: string;
}): string[] {
  const args = [
    `-Dsonar.projectKey=${options.projectKey}`,
    `-Dsonar.organization=${options.organization}`,
    `-Dsonar.branch.name=${options.branch}`,
  ];
  if (options.coverageExclusions !== undefined && options.coverageExclusions.trim() !== "") {
    args.push(`-Dsonar.coverage.exclusions=${options.coverageExclusions}`);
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
  const previous = await findCheckpoint(checkpoints, GATE_AGENT, job.id);
  if (previous?.status === "done" && isGateResult(previous.detail)) {
    return previous.detail;
  }
  const previousFailure = previous?.status === "failed";
  await checkpoints?.markStep(GATE_AGENT, job.id, "running");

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
    });
  }

  const coverageExclusions = await readCoverageExclusions(worktreePath);
  const args = buildSonarScannerArgs({
    projectKey: projectKey!,
    organization: organization!,
    branch,
    ...(coverageExclusions === undefined ? {} : { coverageExclusions }),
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
    });
  }

  const analysisUrl = extractAnalysisUrl(scanner.stdout, projectKey!, branch, options.baseUrl);
  const polled = await pollQualityGate({
    projectKey: projectKey!,
    branch,
    token: token!,
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    baseUrl: options.baseUrl,
    pollIntervalMs: options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS,
    timeoutMs: options.timeoutMs ?? GATE_TIMEOUT_MS,
    now: options.now,
    sleep: options.sleep,
  });
  return finishGate({
    options,
    jobId: job.id,
    branch,
    status: polled.status,
    projectStatus: polled.projectStatus,
    conditions: polled.conditions,
    failingConditions: polled.failingConditions,
    analysisUrl: polled.analysisUrl ?? analysisUrl,
    reasons: polled.reasons,
    previousFailure,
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
        const conditions = Array.isArray(projectStatus?.conditions)
          ? (projectStatus.conditions as GateCondition[])
          : [];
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
    input.jobId,
    passed ? "done" : "failed",
    undefined,
    result,
  );
  return result;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
