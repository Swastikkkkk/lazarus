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

export type GateMode = "branch" | "main";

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
  /** The gate mode: "branch" (default) or "main". */
  mode: GateMode;
  /** The trace id of the traced Sonar poll; absent when no poll ran or tracing recorded none. */
  traceId?: string | null;
  /** The CE task ID from report-task.txt, when available. */
  ceTaskId?: string | null;
  /** The analysis ID from the completed CE task, when available. */
  analysisId?: string | null;
}

export interface GateOptions {
  job: Job;
  branch?: string;
  /** Defaults to workspace/worktrees/<job-id>. */
  worktreePath?: string;
  workspaceDir?: string;
  env?: NodeJS.ProcessEnv;
  runner?: ScannerCommandRunner;
  /** Git runner for the ERROR-gate changed-files read; defaults to runGitCommand. */
  gitRunner?: GitRunner;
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
  /** Optional run ID from the night runner, used to build projectVersion in main mode. */
  runId?: string;
  /** Target patient checkout path for restore scan in main mode; defaults to workspace/target. */
  targetPath?: string;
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
  /** Optional project version for main mode; when set alongside a non-empty branch, both branch.name and projectVersion are used. */
  projectVersion?: string;
  /** Optional sources directories/files for sonar.sources. */
  sources?: string;
  /** Optional tests directories/files for sonar.tests. */
  tests?: string;
}): string[] {
  const args = [
    `-Dsonar.projectKey=${options.projectKey}`,
    `-Dsonar.organization=${options.organization}`,
  ];
  if (options.projectVersion !== undefined && options.projectVersion.trim() !== "") {
    args.push(`-Dsonar.projectVersion=${options.projectVersion}`);
  }
  if (options.branch !== undefined && options.branch.trim() !== "") {
    args.push(`-Dsonar.branch.name=${options.branch}`);
  }
  if (options.coverageExclusions !== undefined && options.coverageExclusions.trim() !== "") {
    args.push(`-Dsonar.coverage.exclusions=${options.coverageExclusions}`);
  }
  if (options.lcovReportPath !== undefined && options.lcovReportPath.trim() !== "") {
    args.push(`-Dsonar.javascript.lcov.reportPaths=${options.lcovReportPath}`);
  }
  if (options.sources !== undefined && options.sources.trim() !== "") {
    args.push(`-Dsonar.sources=${options.sources}`);
  }
  if (options.tests !== undefined && options.tests.trim() !== "") {
    args.push(`-Dsonar.tests=${options.tests}`);
  }
  return args;
}

/**
 * Checks SonarQube for open issues matching the job's sonarIssues.
 * Called after the quality gate passes for per-file SonarQube jobs.
 */
interface SonarIssuesCheckOptions {
  job: Job;
  token: string;
  organization: string;
  projectKey: string;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  gateMode: GateMode;
  branch: string;
  logger?: JsonlLogger;
}

interface SonarIssuesCheckResult {
  passed: boolean;
  reasons: string[];
}

async function checkSonarIssues(options: SonarIssuesCheckOptions): Promise<SonarIssuesCheckResult> {
  const { job, token, organization, projectKey, fetchImpl, baseUrl, gateMode, branch, logger } = options;
  const baseUrlResolved = (baseUrl ?? "https://sonarcloud.io").replace(/\/$/, "");
  
  // Group issues by file to minimize API calls
  const issuesByFile = new Map<string, { rule: string; line: number | null }[]>();
  for (const issue of job.sonarIssues!) {
    const existing = issuesByFile.get(issue.file) ?? [];
    existing.push({ rule: issue.rule, line: issue.line });
    issuesByFile.set(issue.file, existing);
  }

  const reasons: string[] = [];
  
  for (const [file, rules] of issuesByFile) {
    // Build the component key: projectKey:filePath
    const componentKey = `${projectKey}:${file}`;
    const url = new URL(`${baseUrlResolved}/api/issues/search`);
    url.searchParams.set("componentKeys", componentKey);
    url.searchParams.set("resolved", "false");
    url.searchParams.set("ps", "100");
    
    // In branch mode, include the branch parameter
    if (gateMode === "branch") {
      url.searchParams.set("branch", branch);
    }
    // In main mode, no branch parameter (queries main branch)
    
    try {
      const response = await fetchImpl(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        reasons.push(`SonarQube issues search failed for ${file} with HTTP ${response.status}: ${errorText}`);
        continue;
      }
      
      const payload = (await response.json()) as { issues?: Array<{ rule: string; line?: number; status?: string }> };
      const openIssues = payload.issues ?? [];
      
      for (const ruleInfo of rules) {
        const matchingIssue = openIssues.find(
          (iss) => iss.rule === ruleInfo.rule && (ruleInfo.line === null || iss.line === ruleInfo.line)
        );
        if (matchingIssue) {
          reasons.push(`SonarQube still reports ${ruleInfo.rule} in ${file}`);
        }
      }
    } catch (error) {
      reasons.push(`SonarQube issues search failed for ${file}: ${describe(error)}`);
    }
  }

  return { passed: reasons.length === 0, reasons };
}

/** SonarQube issue severities, worst first. Unknown severities rank last. */
const ISSUE_SEVERITY_RANK: Record<string, number> = {
  BLOCKER: 0,
  CRITICAL: 1,
  MAJOR: 2,
  MINOR: 3,
  INFO: 4,
};

/** How many new-issue lines an ERROR gate lists; the rest are counted, not lost. */
const NEW_ISSUE_LINE_CAP = 10;

/** The longest issue message the gate repeats in a reason; a longer one is cut. */
const ISSUE_MESSAGE_MAX_CHARS = 200;

interface RawSonarIssue {
  rule?: string;
  severity?: string;
  component?: string;
  line?: number;
  message?: string;
}

/**
 * Turns one failing quality-gate condition into a reason line: the metric,
 * its actual value and the threshold it missed ("SonarQube gate:
 * new_reliability_rating is 4, must be at most 1"). A condition without the
 * data falls back to its own error text, then to the generic gate-failed line.
 */
function conditionReason(condition: GateCondition): string {
  const { metricKey, comparator, actualValue, errorThreshold, error } = condition;
  if (
    metricKey !== undefined &&
    actualValue !== undefined &&
    errorThreshold !== undefined &&
    (comparator === "GT" || comparator === "LT")
  ) {
    const bound = comparator === "GT" ? "at most" : "at least";
    return `SonarQube gate: ${metricKey} is ${actualValue}, must be ${bound} ${errorThreshold}`;
  }
  if (error !== undefined && error !== "") {
    return error;
  }
  return "SonarQube quality gate failed";
}

/** The file an issue belongs to, with the project key prefix stripped. */
function issueFile(component: string | undefined, projectKey: string): string {
  if (component === undefined || component === "") {
    return "";
  }
  const prefix = `${projectKey}:`;
  return component.startsWith(prefix) ? component.slice(prefix.length) : component;
}

function severityRank(severity: string | undefined): number {
  const ranks: Record<string, number | undefined> = ISSUE_SEVERITY_RANK;
  const rank = severity === undefined ? undefined : ranks[severity];
  return rank ?? 5;
}

/**
 * The files the job changed, read from the job worktree: the merge base with
 * the target branch, then the diff to HEAD. Any git failure means an empty
 * set; the issue order only loses its changed-files preference.
 */
async function readJobChangedFiles(options: {
  worktreePath: string;
  targetBranch: string;
  gitRunner: GitRunner;
}): Promise<Set<string>> {
  try {
    const base = await options.gitRunner(["merge-base", "HEAD", options.targetBranch], options.worktreePath);
    if (base.exitCode !== 0 || base.stdout.trim() === "") {
      return new Set();
    }
    const diff = await options.gitRunner(["diff", "--name-only", base.stdout.trim(), "HEAD"], options.worktreePath);
    if (diff.exitCode !== 0) {
      return new Set();
    }
    return new Set(diff.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== ""));
  } catch {
    return new Set();
  }
}

/**
 * Reads the new issues behind an ERROR gate and formats them worst severity
 * first, the job's changed files before others, at most ten lines plus an
 * "and N more" count. A failed or empty search adds nothing; it never throws.
 */
async function readNewIssueLines(options: {
  token: string;
  projectKey: string;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  gateMode: GateMode;
  branch: string;
  worktreePath: string;
  targetBranch: string;
  gitRunner: GitRunner;
}): Promise<string[]> {
  const { token, projectKey, fetchImpl, gateMode, branch, worktreePath, targetBranch, gitRunner } = options;
  const baseUrlResolved = (options.baseUrl ?? "https://sonarcloud.io").replace(/\/$/, "");
  const url = new URL(`${baseUrlResolved}/api/issues/search`);
  url.searchParams.set("componentKeys", projectKey);
  url.searchParams.set("resolved", "false");
  url.searchParams.set("inNewCodePeriod", "true");
  url.searchParams.set("ps", "50");
  // In branch mode, include the branch parameter; in main mode there is none.
  if (gateMode === "branch") {
    url.searchParams.set("branch", branch);
  }

  let payload: { issues?: unknown; total?: unknown };
  try {
    const response = await fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      return [];
    }
    payload = (await response.json()) as { issues?: unknown; total?: unknown };
  } catch {
    return [];
  }

  const issues = Array.isArray(payload.issues) ? (payload.issues as RawSonarIssue[]) : [];
  if (issues.length === 0) {
    return [];
  }

  const changedFiles = await readJobChangedFiles({ worktreePath, targetBranch, gitRunner });
  const entries = issues
    .filter((issue) => typeof issue.rule === "string" && issue.rule !== "")
    .map((issue) => {
      const file = issueFile(issue.component, projectKey);
      return {
        issue,
        file,
        rank: severityRank(issue.severity),
        changed: changedFiles.has(file) ? 1 : 0,
      };
    })
    .sort((a, b) => a.rank - b.rank || b.changed - a.changed);

  const lines = entries.slice(0, NEW_ISSUE_LINE_CAP).map((entry) => {
    const { issue, file } = entry;
    const message = redact(
      (typeof issue.message === "string" ? issue.message : "").slice(0, ISSUE_MESSAGE_MAX_CHARS),
      token,
    );
    const where = file === "" ? "" : ` in ${file}`;
    const atLine = typeof issue.line === "number" ? ` line ${issue.line}` : "";
    return `${issue.rule}${where}${atLine}: ${message}`;
  });
  const total = typeof payload.total === "number" ? payload.total : issues.length;
  if (total > lines.length) {
    lines.push(`and ${total - lines.length} more`);
  }
  return lines;
}

/**
 * The reasons of an ERROR gate: one line per failing condition, then the new
 * issues. With no failing conditions the poll's own text stays.
 */
async function buildErrorGateReasons(input: {
  pollResult: QualityGatePollResult;
  token: string;
  projectKey: string;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  gateMode: GateMode;
  branch: string;
  worktreePath: string;
  targetBranch: string;
  gitRunner: GitRunner;
}): Promise<string[]> {
  const issueLines = await readNewIssueLines(input);
  const conditionLines = input.pollResult.failingConditions.map(conditionReason);
  if (conditionLines.length === 0) {
    return input.pollResult.reasons;
  }
  return [...conditionLines, ...issueLines];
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

  // Read gate mode from env: "branch" (default) or "main"
  const gateMode = (env.LAZARUS_SONAR_GATE_MODE?.trim() === "main" ? "main" : "branch") as GateMode;
  const runId = options.runId ?? "run";
  const attempt = options.attempt ?? 1;
  const projectVersion = gateMode === "main" ? `${runId}-${job.id}-a${attempt}` : undefined;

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
      mode: gateMode,
    });
  }

  const coverageExclusions = await readCoverageExclusions(worktreePath);
  const lcovReportPath = await findLcovReport(worktreePath);
  // In main mode, use the patient's main branch (TARGET_BRANCH, default "main") for sonar.branch.name
  // alongside projectVersion. In branch mode, use the job branch.
  const scannerBranch = gateMode === "main" ? (env.TARGET_BRANCH?.trim() || "main") : branch;
  const sonarSources = env.LAZARUS_SONAR_SOURCES?.trim();
  const sonarTests = env.LAZARUS_SONAR_TESTS?.trim();
  const args = buildSonarScannerArgs({
    projectKey: projectKey!,
    organization: organization!,
    branch: scannerBranch,
    projectVersion,
    ...(coverageExclusions === undefined ? {} : { coverageExclusions }),
    ...(lcovReportPath === undefined ? {} : { lcovReportPath }),
    ...(sonarSources === undefined || sonarSources === "" ? {} : { sources: sonarSources }),
    ...(sonarTests === undefined || sonarTests === "" ? {} : { tests: sonarTests }),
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

  // Read ceTaskId from report-task.txt while the scanner's folder is still
  // there, then remove it so a retry never commits the leftovers
  // (night-50546059890 J09).
  let ceTaskId: string | null = null;
  if (scanner.exitCode === 0) {
    try {
      const reportTaskPath = path.join(worktreePath, ".scannerwork", "report-task.txt");
      const reportTaskContent = await fs.readFile(reportTaskPath, "utf8");
      for (const line of reportTaskContent.split(/\r?\n/)) {
        if (line.startsWith("ceTaskId=")) {
          ceTaskId = line.slice("ceTaskId=".length).trim();
          break;
        }
      }
    } catch {
      // report-task.txt not found or unreadable; proceed with branch-based polling
    }
  }
  await removeScannerWork(worktreePath);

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
      ceTaskId: null,
      analysisId: null,
      mode: gateMode,
    });
  }

  const analysisUrl = extractAnalysisUrl(scanner.stdout, projectKey!, branch, options.baseUrl);

  let pollResult: QualityGatePollResult;
  let analysisId: string | null = null;
  let poll: { value: QualityGatePollResult; traceId: string | null } | null = null;

  if (ceTaskId) {
    // Poll CE task status
    const ceResult = await pollCeTask({
      ceTaskId,
      token: token!,
      fetchImpl: options.fetchImpl ?? globalThis.fetch,
      baseUrl: options.baseUrl,
      pollIntervalMs: options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS,
      timeoutMs: options.timeoutMs ?? GATE_TIMEOUT_MS,
      now: options.now,
      sleep: options.sleep,
    });
    if (ceResult.status === "FAILED" || ceResult.status === "CANCELED") {
      return finishGate({
        options,
        jobId: job.id,
        branch,
        status: "CE_FAILED",
        projectStatus: null,
        conditions: [],
        failingConditions: [],
        analysisUrl,
        reasons: [ceResult.errorMessage ?? `CE task ${ceResult.status}`],
        previousFailure,
        traceId: null,
        ceTaskId,
        analysisId: null,
        mode: gateMode,
      });
    }
    // SUCCESS
    analysisId = ceResult.analysisId;
    poll = await tracedCall("gate.sonar-poll", () =>
      pollQualityGate({
        projectKey: projectKey!,
        ...(analysisId ? {} : gateMode === "main" ? {} : { branch }),
        token: token!,
        fetchImpl: options.fetchImpl ?? globalThis.fetch,
        baseUrl: options.baseUrl,
        pollIntervalMs: options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS,
        timeoutMs: options.timeoutMs ?? GATE_TIMEOUT_MS,
        now: options.now ?? (() => Date.now()),
        sleep: options.sleep ?? defaultSleep,
        analysisId: analysisId ?? undefined,
      }),
    );
    pollResult = poll!.value;
  } else {
    // No ceTaskId, fall back to branch-based polling (or no branch in main mode)
    poll = await tracedCall("gate.sonar-poll", () =>
      pollQualityGate({
        projectKey: projectKey!,
        ...(gateMode === "main" ? {} : { branch }),
        token: token!,
        fetchImpl: options.fetchImpl ?? globalThis.fetch,
        baseUrl: options.baseUrl,
        pollIntervalMs: options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS,
        timeoutMs: options.timeoutMs ?? GATE_TIMEOUT_MS,
        now: options.now ?? (() => Date.now()),
        sleep: options.sleep ?? defaultSleep,
      }),
    );
    pollResult = poll.value;
  }

  // An ERROR gate says why before its result is logged and before a restore
  // scan replaces the analysis: the failing conditions plus the new issues, so
  // a retry knows what to fix.
  const reasons =
    pollResult.status === "ERROR"
      ? await buildErrorGateReasons({
          pollResult,
          token: token!,
          projectKey: projectKey!,
          fetchImpl: options.fetchImpl ?? globalThis.fetch,
          baseUrl: options.baseUrl,
          gateMode,
          branch,
          worktreePath,
          targetBranch: env.TARGET_BRANCH?.trim() || "main",
          gitRunner: options.gitRunner ?? runGitCommand,
        })
      : pollResult.reasons;

  const gateResult = await finishGate({
    options,
    jobId: job.id,
    branch,
    status: pollResult.status,
    projectStatus: pollResult.projectStatus,
    conditions: pollResult.conditions,
    failingConditions: pollResult.failingConditions,
    analysisUrl: pollResult.analysisUrl ?? analysisUrl,
    reasons,
    previousFailure,
    traceId: poll.traceId,
    ceTaskId,
    analysisId,
    mode: gateMode,
  });

  // If the job has sonarIssues and the quality gate passed, check SonarQube for open issues
  if (gateResult.passed && job.sonarIssues && job.sonarIssues.length > 0) {
    const sonarIssuesCheck = await checkSonarIssues({
      job,
      token: token!,
      organization: organization!,
      projectKey: projectKey!,
      fetchImpl: options.fetchImpl ?? globalThis.fetch,
      baseUrl: options.baseUrl,
      gateMode,
      branch,
      logger,
    });
    if (!sonarIssuesCheck.passed) {
      return finishGate({
        options,
        jobId: job.id,
        branch,
        status: "SONAR_ISSUES_REMAIN",
        projectStatus: gateResult.projectStatus,
        conditions: gateResult.conditions,
        failingConditions: gateResult.failingConditions,
        analysisUrl: gateResult.analysisUrl,
        reasons: sonarIssuesCheck.reasons,
        previousFailure,
        traceId: gateResult.traceId ?? null,
        ceTaskId: gateResult.ceTaskId ?? null,
        analysisId: gateResult.analysisId ?? null,
        mode: gateMode,
      });
    }
  }

  // In main mode, if gate failed, run restore scan on target checkout
  if (gateMode === "main" && !gateResult.passed) {
    const targetPath = options.targetPath ?? path.join(workspaceDir, "target");
    const restoreProjectVersion = `${runId}-${job.id}-restore`;
    await logger?.log({
      agent: GATE_AGENT,
      event: "gate.restore.start",
      job: job.id,
      detail: { targetPath, projectVersion: restoreProjectVersion },
    });
    try {
      const restoreResult = await runRestoreScan({
        projectKey: projectKey!,
        organization: organization!,
        token: token!,
        targetPath,
        coverageExclusions,
        lcovReportPath,
        projectVersion: restoreProjectVersion,
        baseUrl: options.baseUrl,
        pollIntervalMs: options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS,
        timeoutMs: options.timeoutMs ?? GATE_TIMEOUT_MS,
        now: options.now,
        sleep: options.sleep,
        fetchImpl: options.fetchImpl ?? globalThis.fetch,
        runner: options.runner ?? runScannerCommand,
        logger,
        checkpoints,
        env,
      });
      await logger?.log({
        agent: GATE_AGENT,
        event: "gate.restored",
        job: job.id,
        detail: { ok: restoreResult.passed, reason: restoreResult.reasons.join("; ") },
      });
    } catch (error) {
      await logger?.log({
        agent: GATE_AGENT,
        event: "gate.restored",
        job: job.id,
        detail: { ok: false, reason: `restore scan failed: ${describe(error)}` },
      });
    }
    // A failed restore does not change the job's verdict; return original gateResult
    return gateResult;
  }

  return gateResult;
}

/**
 * Removes the scanner's leftover .scannerwork folder from a checkout so the
 * next attempt never commits it. A missing folder is not an error.
 */
async function removeScannerWork(cwd: string): Promise<void> {
  try {
    await fs.rm(path.join(cwd, ".scannerwork"), { recursive: true, force: true });
  } catch {
    // Never fail the gate over scanner leftovers.
  }
}

interface RestoreScanOptions {
  projectKey: string;
  organization: string;
  token: string;
  targetPath: string;
  coverageExclusions: string | undefined;
  lcovReportPath: string | undefined;
  projectVersion: string;
  baseUrl?: string;
  pollIntervalMs: number;
  timeoutMs: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  fetchImpl: typeof fetch;
  runner: ScannerCommandRunner;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  env: NodeJS.ProcessEnv;
}

interface RestoreScanResult {
  passed: boolean;
  reasons: string[];
}

/**
 * Runs a restore scan on the target checkout with a specific projectVersion.
 * Used in main mode when the quality gate fails, to scan the patient checkout
 * with the "previous_version" new code period.
 */
async function runRestoreScan(options: RestoreScanOptions): Promise<RestoreScanResult> {
  const {
    projectKey,
    organization,
    token,
    targetPath,
    coverageExclusions,
    lcovReportPath,
    projectVersion,
    baseUrl,
    pollIntervalMs,
    timeoutMs,
    now = () => Date.now(),
    sleep = defaultSleep,
    fetchImpl,
    runner,
    logger,
    checkpoints,
    env,
  } = options;

  // In main mode, use the patient's main branch (TARGET_BRANCH, default "main") for sonar.branch.name
  // alongside projectVersion.
  const scannerBranch = env.TARGET_BRANCH?.trim() || "main";
  const sonarSources = env.LAZARUS_SONAR_SOURCES?.trim();
  const sonarTests = env.LAZARUS_SONAR_TESTS?.trim();
  const args = buildSonarScannerArgs({
    projectKey,
    organization,
    branch: scannerBranch,
    projectVersion,
    coverageExclusions,
    lcovReportPath,
    ...(sonarSources === undefined || sonarSources === "" ? {} : { sources: sonarSources }),
    ...(sonarTests === undefined || sonarTests === "" ? {} : { tests: sonarTests }),
  });

  let scanner: CommandOutcome;
  try {
    scanner = await runner("sonar-scanner", args, {
      cwd: targetPath,
      env: { ...env, SONAR_TOKEN: token },
      inheritEnv: false,
      shell: false,
    });
  } catch (error) {
    scanner = { exitCode: null, stdout: "", stderr: describe(error) };
  }

  if (scanner.exitCode !== 0) {
    return {
      passed: false,
      reasons: [`sonar-scanner exited with code ${scanner.exitCode}: ${redact(scanner.stderr, token)}`.trim()],
    };
  }

  // Read ceTaskId from report-task.txt
  let ceTaskId: string | null = null;
  try {
    const reportTaskPath = path.join(targetPath, ".scannerwork", "report-task.txt");
    const reportTaskContent = await fs.readFile(reportTaskPath, "utf8");
    for (const line of reportTaskContent.split(/\r?\n/)) {
      if (line.startsWith("ceTaskId=")) {
        ceTaskId = line.slice("ceTaskId=".length).trim();
        break;
      }
    }
  } catch {
    // report-task.txt not found or unreadable; proceed without ceTaskId
  }

  let analysisId: string | null = null;

  if (ceTaskId) {
    // Poll CE task status
    const ceResult = await pollCeTask({
      ceTaskId,
      token,
      fetchImpl,
      baseUrl,
      pollIntervalMs,
      timeoutMs,
      now,
      sleep,
    });
    if (ceResult.status === "FAILED" || ceResult.status === "CANCELED") {
      return {
        passed: false,
        reasons: [ceResult.errorMessage ?? `CE task ${ceResult.status}`],
      };
    }
    // SUCCESS
    analysisId = ceResult.analysisId;
  }

  // Poll quality gate - in main mode, we query by analysisId or projectKey only (no branch)
  const poll = await tracedCall("gate.sonar-poll", () =>
    pollQualityGate({
      projectKey,
      ...(analysisId ? { analysisId } : {}), // no branch in main mode
      token,
      fetchImpl,
      baseUrl,
      pollIntervalMs,
      timeoutMs,
      now: now ?? (() => Date.now()),
      sleep: sleep ?? defaultSleep,
      analysisId: analysisId ?? undefined,
    }),
  );

  const pollResult = poll.value;
  return {
    passed: pollResult.status === "OK",
    reasons: pollResult.reasons,
  };
}

export const runQualityGate = runGate;

export interface QualityGatePollOptions {
  projectKey: string;
  /** Branch name; required when analysisId is not provided. In main mode without analysisId, omit to query main branch. */
  branch?: string;
  token: string;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** Optional analysis ID to query project_status by analysis instead of projectKey+branch. */
  analysisId?: string;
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
  if (options.analysisId) {
    url.searchParams.set("analysisId", options.analysisId);
  } else {
    url.searchParams.set("projectKey", options.projectKey);
    if (options.branch !== undefined) {
      url.searchParams.set("branch", options.branch);
    }
  }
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
        // Fail fast on 4xx errors (except 429 Too Many Requests)
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          let message = `quality gate status request failed with HTTP ${response.status}`;
          try {
            const body = (await response.json()) as { errors?: Array<{ msg?: unknown }> };
            const firstError = body?.errors?.[0]?.msg;
            if (typeof firstError === "string" && firstError !== "") {
              message += `: ${firstError}`;
            }
          } catch {
            // ignore JSON parse errors
          }
          return {
            status: "ERROR_HTTP",
            projectStatus: null,
            conditions: [],
            failingConditions: [],
            analysisUrl: null,
            reasons: [message],
          };
        }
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

interface CeTaskPollOptions {
  ceTaskId: string;
  token: string;
  fetchImpl: typeof fetch;
  baseUrl?: string;
  pollIntervalMs?: number;
  timeoutMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

interface CeTaskPollResult {
  status: "SUCCESS" | "FAILED" | "CANCELED" | "PENDING" | "ERROR_HTTP";
  analysisId: string | null;
  errorMessage: string | null;
}

/** Polls the SonarQube Cloud CE task status until it completes or times out. */
async function pollCeTask(options: CeTaskPollOptions): Promise<CeTaskPollResult> {
  const interval = options.pollIntervalMs ?? GATE_POLL_INTERVAL_MS;
  const timeout = options.timeoutMs ?? GATE_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? defaultSleep;
  const baseUrl = (options.baseUrl ?? "https://sonarcloud.io").replace(/\/$/, "");
  const url = new URL(`${baseUrl}/api/ce/task`);
  url.searchParams.set("id", options.ceTaskId);
  const started = now();
  let lastError = "CE task status was not returned";

  while (now() - started < timeout) {
    try {
      const response = await options.fetchImpl(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${options.token}` },
      });
      if (!response.ok) {
        // Fail fast on 4xx errors (except 429 Too Many Requests)
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          let message = `CE task status request failed with HTTP ${response.status}`;
          try {
            const body = (await response.json()) as { errors?: Array<{ msg?: unknown }> };
            const firstError = body?.errors?.[0]?.msg;
            if (typeof firstError === "string" && firstError !== "") {
              message += `: ${firstError}`;
            }
          } catch {
            // ignore JSON parse errors
          }
          return {
            status: "ERROR_HTTP",
            analysisId: null,
            errorMessage: message,
          };
        }
        lastError = `CE task status request failed with HTTP ${response.status}`;
      } else {
        const payload = (await response.json()) as {
          task?: { status?: unknown; analysisId?: unknown; errorMessage?: unknown };
        };
        const task = payload.task;
        const status = typeof task?.status === "string" ? task.status : null;
        const analysisId = typeof task?.analysisId === "string" ? task.analysisId : null;
        const errorMessage = typeof task?.errorMessage === "string" ? task.errorMessage : null;
        if (status === "SUCCESS" || status === "FAILED" || status === "CANCELED") {
          return { status, analysisId, errorMessage };
        }
        if (status === "PENDING" || status === "IN_PROGRESS") {
          lastError = `CE task is ${status.toLowerCase()}`;
        } else {
          return {
            status: "ERROR_HTTP",
            analysisId: null,
            errorMessage: `CE task returned unexpected status: ${status ?? "unknown"}`,
          };
        }
      }
    } catch (error) {
      lastError = `CE task status request failed: ${describe(error)}`;
    }

    const remaining = timeout - (now() - started);
    if (remaining <= 0) {
      break;
    }
    await sleep(Math.min(interval, remaining));
  }

  return {
    status: "ERROR_HTTP",
    analysisId: null,
    errorMessage: `CE task did not complete within ${Math.round(timeout / 60_000)} minutes: ${lastError}`,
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
  ceTaskId?: string | null;
  analysisId?: string | null;
  mode: GateMode;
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
    mode: input.mode,
    ...(input.traceId === null ? {} : { traceId: input.traceId }),
    ceTaskId: input.ceTaskId ?? null,
    analysisId: input.analysisId ?? null,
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
