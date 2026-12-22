import { promises as fs } from "node:fs";
import path from "node:path";
import { loadConfig, type LazarusConfig } from "./config.js";
import { JsonlLogger } from "./log/jsonl-logger.js";
import { CheckpointStore, type CheckpointRecord } from "./state/checkpoint-store.js";
import {
  buildVitals,
  TRIAGE_JOB,
  TRIAGE_STEPS,
  TRIAGE_DIAGNOSIS_STEP,
  type BuildVitalsOptions,
  type PatientVitals,
  type SonarIssue,
  type SonarMetrics,
} from "./agents/triage.js";
import {
  diagnoseWithAgent,
  type TriageDiagnosis,
  type TriageAgentOptions,
} from "./agents/triage-agent.js";
import {
  PLANNER_JOB,
  PLANNER_STEP,
  type BuildPlanOptions,
  type Job,
  type OmegaAgentRunner,
  type Plan,
} from "./agents/planner.js";
import { planJobsWithMode } from "./agents/planner-agent.js";
import { createJiraClient } from "./jira/client.js";
import { createIssueTracker } from "./jira/issues.js";
import { createJiraNotifier } from "./jira/notify.js";
import { DEFAULT_MAX_TICKETS, createJiraSync, parseAgentAccounts } from "./jira/sync.js";
import {
  readNoSafeFixLine,
  readSurgeonTimeoutMinutes,
  runGitCommand,
  runSurgeon,
  type GitRunner,
  type SurgeonOptions,
  type SurgeonResult,
  SURGEON_AUTHOR,
} from "./agents/surgeon.js";
import { verifyJob, type VerificationResult, type VerifierOptions } from "./agents/verifier.js";
import { checkDoneCondition, isPartialFixNote, TARGET_TESTS_DONE_CONDITION, type DoneConditionContext } from "./agents/verifier.js";
import { patientInstallCommand, patientTestCommand, parseFailedTestNames, parseTestOutput, runCommand, fileExists, type CommandRunner } from "./agents/triage.js";
import { canonicalTestName } from "./agents/test-names.js";
import {
  mergeJob,
  MERGE_AGENT,
  runGate,
  type GateOptions,
  type GateResult,
  type MergeOptions,
  type MergeResult,
} from "./agents/gate.js";
import {
  normalizeDoneCondition,
  ROUNDS_JOB_ID,
  readWatchMinutes,
  roundStepName,
  runFixRounds,
  runWatch,
  type FixRoundsDeps,
  type WatchCheck,
} from "./rounds.js";
import { trimTrailing } from "./text.js";
import { rememberNoSafeFix, splitKnownNoSafeFix } from "./memory/no-safe-fix.js";

export const NIGHT_AGENT = "night";
export const DEFAULT_NIGHT_MAX_HOURS = 6;
export const DEFAULT_NIGHT_MAX_JOBS = 60;
export const DEFAULT_VERIFY_MARGIN_MINUTES = 8;
export const DEFAULT_AFTER_VITALS_MINUTES = 10;

export interface NightSteps {
  triage(options: BuildVitalsOptions): Promise<PatientVitals>;
  planner(options: BuildPlanOptions): Promise<Plan>;
  surgeon(options: SurgeonOptions): Promise<SurgeonResult>;
  verifier(options: VerifierOptions): Promise<VerificationResult>;
  gate(options: GateOptions): Promise<GateResult>;
  merge(options: MergeOptions): Promise<MergeResult>;
}

export type NightFinishReason = "plan_complete" | "NIGHT_MAX_HOURS" | "NIGHT_MAX_JOBS" | "deadline";

export interface NightSummary {
  reason: NightFinishReason;
  jobsAttempted: number;
  jobsMerged: number;
  jobsNeedsHuman: number;
  jobsSkipped: number;
  jobsAlreadyDone: number;
  /** Jobs the Surgeon refused as unsafe: its answer opened a line with "no safe fix:". */
  jobsNoSafeFix: number;
  /** Fix rounds that ran jobs after the first plan. */
  rounds: number;
  /** Watches that ran after the fix rounds, counting every logged check. */
  watches: number;
  /** Watches that found new work and ran a fix round. */
  changes: number;
  runStamp: string;
}

export interface NightOptions {
  env?: NodeJS.ProcessEnv;
  workspaceDir?: string;
  runsDir?: string;
  statePath?: string;
  runId?: string;
  now?: () => Date;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  gitRunner?: GitRunner;
  /** The fetch implementation for the Jira client; defaults to the global fetch. */
  fetch?: typeof fetch;
  /** The Omega agent run function for PLANNER_MODE=agent; defaults to omega-sdk's runAgent. */
  plannerRunner?: OmegaAgentRunner;
  /** The Omega agent run function for the Triage agent; defaults to omega-sdk's runAgent. */
  triageRunner?: (env: NodeJS.ProcessEnv, options?: { fetch?: typeof fetch }) => Promise<import("./agents/planner-agent.js").OmegaAgentRunner>;
  /** Injected command runner for pre-checks; defaults to runCommand. */
  commandRunner?: CommandRunner;
  /** Sleeps between two watches in milliseconds; defaults to a setTimeout promise so tests never wait. */
  sleep?: (ms: number) => Promise<void>;
  steps?: Partial<NightSteps>;
}

/** The real wait between two watches: a setTimeout promise. */
function sleepMilliseconds(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Longest the night waits for its listeners (the Jira sync) to settle. */
const LISTENER_FLUSH_CAP_MS = 30_000;

/** Waits for every promise the logger's listeners returned, capped at 30 seconds. */
async function flushListenersWithCap(logger: JsonlLogger): Promise<void> {
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      logger.flushListeners(),
      new Promise<void>((resolve) => {
        capTimer = setTimeout(resolve, LISTENER_FLUSH_CAP_MS);
      }),
    ]);
  } finally {
    if (capTimer !== undefined) clearTimeout(capTimer);
  }
}

type StoredJobStatus =
  | "running"
  | "retry"
  | "merged"
  | "needs_human"
  | "skipped"
  | "already_done"
  | "no_safe_fix";

interface StoredJobState {
  status: StoredJobStatus;
  attempt: number;
  reasons?: string[];
  commitSha?: string;
  /** The stage that last rejected this job (surgeon, policy, verification, gate, merge). */
  lastRejectionStage?: string;
}

interface NightContext {
  env: NodeJS.ProcessEnv;
  config: LazarusConfig;
  patientPath: string;
  workspaceDir: string;
  logger: JsonlLogger;
  checkpoints: CheckpointStore;
  gitRunner: GitRunner;
  now: () => Date;
  plannerRunner?: OmegaAgentRunner;
  triageRunner?: (env: NodeJS.ProcessEnv, options?: { fetch?: typeof fetch }) => Promise<import("./agents/planner-agent.js").OmegaAgentRunner>;
  steps: NightSteps;
  commandRunner: CommandRunner;
}

const DEFAULT_STEPS: NightSteps = {
  triage: buildVitals,
  planner: planJobsWithMode,
  surgeon: runSurgeon,
  verifier: verifyJob,
  gate: runGate,
  merge: mergeJob,
};

/** Clone into workspace/target, or fetch the configured branch in that existing checkout. */
export async function ensurePatientCheckout(options: {
  config: LazarusConfig;
  workspaceDir?: string;
  gitRunner?: GitRunner;
}): Promise<string> {
  const workspaceDir = path.resolve(options.workspaceDir ?? "workspace");
  const targetPath = path.resolve(workspaceDir, "target");
  if (path.dirname(targetPath) !== workspaceDir) {
    throw new Error("The patient checkout must stay inside workspace/target");
  }
  await fs.mkdir(workspaceDir, { recursive: true });
  const git = options.gitRunner ?? runGitCommand;
  const exists = await pathExists(targetPath);
  if (!exists) {
    const cloned = await git(["clone", options.config.targetRepoUrl, targetPath], workspaceDir);
    assertGitOk(cloned, "git clone");
  } else {
    if (!(await fs.stat(targetPath)).isDirectory()) {
      throw new Error(`Patient checkout is not a directory: ${targetPath}`);
    }
    const fetched = await git(["fetch", "origin", options.config.targetBranch], targetPath);
    assertGitOk(fetched, "git fetch");
  }
  return targetPath;
}

/** Run one unattended night. Operational job failures resolve; setup/checkpoint crashes reject. */
export async function runNight(options: NightOptions = {}): Promise<NightSummary> {
  const env = options.env ?? process.env;
  // A bad Surgeon budget fails here, like readBudget does for the night budgets,
  // before checkout, triage or any job starts.
  readSurgeonTimeoutMinutes(env);
  // After-vitals budget: must be a positive integer; invalid stops the night before the first job.
  readAfterVitalsMinutes(env);
  // Watch budget: must be a positive integer; invalid stops the night before the first job.
  const watchMinutes = readWatchMinutes(env);
  const config = loadConfig(env);
  const now = options.now ?? (() => new Date());
  const firstNow = now();
  const runsDir = options.runsDir ?? "runs";
  const workspaceDir = path.resolve(options.workspaceDir ?? "workspace");
  const logger = options.logger ?? new JsonlLogger({ runsDir, now });
  const envRunId = env.LAZARUS_RUN_ID?.trim();
  const defaultRunId = envRunId !== undefined && envRunId !== "" ? envRunId : `night-${firstNow.toISOString().slice(0, 10)}`;
  const checkpoints =
    options.checkpoints ??
    (await CheckpointStore.open({
      statePath: options.statePath ?? path.join(runsDir, "state", "night.json"),
      runId: options.runId ?? defaultRunId,
      now,
    }));
  const initialRecords = await checkpoints.load();
  const patientPath = await ensurePatientCheckout({
    config,
    workspaceDir,
    gitRunner: options.gitRunner,
  });
  const startedAt = previousNightStart(initialRecords) ?? firstNow.toISOString();
  const isFirstStart = !initialRecords.some((record) => record.jobId === NIGHT_AGENT && record.step === "started");
  if (isFirstStart) {
    // The stamp rides the state, so a restart can find this night's log again.
    await checkpoints.markStep(NIGHT_AGENT, "started", "done", undefined, { startedAt, runStamp: logger.runStamp });
  }
  // Jira tickets ride the log stream: when the env carries the settings, the
  // sync listens to every event from before night.started on. Without them no
  // client exists, no listener is added and no request is ever made.
  const jiraClient = createJiraClient({ env, fetch: options.fetch });
  if (jiraClient !== null) {
    const jiraSync = createJiraSync(jiraClient, {
      warn: (message) => {
        void logger.log({ agent: "jira", event: "jira.warn", detail: { message } }).catch(() => {});
      },
      agentAccounts: parseAgentAccounts(env.JIRA_AGENT_ACCOUNTS ?? ""),
      maxTickets: readJiraMaxTickets(env),
      notifier: createJiraNotifier({ env, fetch: options.fetch }),
      issues: createIssueTracker({ env, fetch: options.fetch }),
      jiraBaseUrl: trimTrailing(env.JIRA_BASE_URL?.trim() ?? "", "/"),
    });
    logger.addListener(jiraSync.onEvent);
  }
  if (isFirstStart) {
    await logger.log({
      agent: NIGHT_AGENT,
      event: "night.started",
      detail: { patientPath, targetBranch: config.targetBranch, runId: checkpoints.runId },
    });
  } else {
    // A restart never re-opens the night: it states its gap openly instead.
    await logger.log({
      agent: NIGHT_AGENT,
      event: "night.resumed",
      detail: {
        ...resumeDetail(initialRecords),
        runId: checkpoints.runId,
        sinceLastEventSeconds: await sinceLastEventSeconds(logger, now),
      },
    });
  }

  const context: NightContext = {
    env,
    config,
    patientPath,
    workspaceDir,
    logger,
    checkpoints,
    gitRunner: options.gitRunner ?? runGitCommand,
    now,
    plannerRunner: options.plannerRunner,
    triageRunner: options.triageRunner,
    steps: { ...DEFAULT_STEPS, ...options.steps },
    commandRunner: options.commandRunner ?? runCommand,
  };
  const vitals = await triageOnce(context);
  const maxHours = readBudget(env, "NIGHT_MAX_HOURS", DEFAULT_NIGHT_MAX_HOURS);
  const maxJobs = readBudget(env, "NIGHT_MAX_JOBS", DEFAULT_NIGHT_MAX_JOBS);
  const plan = await planOnce(context, vitals, maxJobs);
  const surgeonTimeoutMinutes = readSurgeonTimeoutMinutes(env);
  const verifyMarginMinutes = readVerifyMarginMinutes(env);
  const afterVitalsMinutes = readAfterVitalsMinutes(env);
  const deadlineMs = Date.parse(startedAt) + maxHours * 60 * 60 * 1000;
  const needMinutes = surgeonTimeoutMinutes + verifyMarginMinutes;
  let reason: NightFinishReason = "plan_complete";

  for (const job of plan.jobs) {
    const records = await checkpoints.load();
    const state = storedJobState(records, job.id);
    if (isTerminal(records, job.id)) {
      continue;
    }
    if (state === undefined) {
      const nowMs = now().getTime();
      if (nowMs >= deadlineMs) {
        reason = "NIGHT_MAX_HOURS";
        break;
      }
      const minutesLeft = (deadlineMs - nowMs) / 60000;
      if (minutesLeft < needMinutes) {
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "night.time_left",
          job: job.id,
          detail: { minutesLeft: Math.round(minutesLeft), needMinutes, jobId: job.id, attempt: 1 },
        });
        reason = "NIGHT_MAX_HOURS";
        break;
      }
      if (attemptedJobs(records, plan.jobs) >= maxJobs) {
        reason = "NIGHT_MAX_JOBS";
        break;
      }
    }
    await runPlannedJob(job, state, context, deadlineMs, needMinutes);
    // After a job completes, check if the night ended due to time during the job
    const afterRecords = await checkpoints.load();
    const afterState = storedJobState(afterRecords, job.id);
    if (afterState?.status === "needs_human" && afterState.reasons?.includes("no time left for a retry")) {
      reason = "NIGHT_MAX_HOURS";
      break;
    }
  }

  // Second pass: retry jobs that need human and failed at surgeon, policy,
  // verification or gate stage. Every retry is a real third attempt, and the
  // attempt number alone bounds it: a job never runs a fourth time, even
  // after a crash and resume.
  const secondPassRecords = await checkpoints.load();
  const secondPassJobs = plan.jobs.filter((job) => isSecondPassJob(storedJobState(secondPassRecords, job.id)));

  if (secondPassJobs.length > 0) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "night.second_pass.started",
      detail: { jobs: secondPassJobs.map((j) => j.id) },
    });

    let merged = 0;
    let stillNeedsHuman = 0;
    let skippedForTime = 0;

    for (const job of secondPassJobs) {
      // Check time before each retry
      const nowMs = context.now().getTime();
      if (nowMs >= deadlineMs) {
        skippedForTime++;
        continue;
      }
      const minutesLeft = (deadlineMs - nowMs) / 60000;
      if (minutesLeft < needMinutes) {
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "night.time_left",
          job: job.id,
          detail: { minutesLeft: Math.round(minutesLeft), needMinutes, jobId: job.id, attempt: 3 },
        });
        skippedForTime++;
        continue;
      }

      // Run the job again through the normal attempt path
      const jobState = storedJobState(secondPassRecords, job.id);
      await runSecondPassRetry(job, jobState, context, deadlineMs, needMinutes);

      // Check the result
      const updatedRecords = await checkpoints.load();
      const updatedState = storedJobState(updatedRecords, job.id);
      if (updatedState?.status === "merged") {
        merged++;
      } else if (updatedState?.status === "needs_human") {
        stillNeedsHuman++;
      }
    }

    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "night.second_pass.finished",
      detail: { merged, stillNeedsHuman, skippedForTime },
    });
  }

  // Fix rounds: keep treating the patient after the first plan and the second
  // pass are done, while the deadline leaves room for another try and the night
  // is under its job cap. A round's plan crash stops the rounds, not the night.
  const roundRecords = await checkpoints.load();
  const nightJobs: Job[] = [...plan.jobs, ...allSavedRoundJobs(roundRecords)];
  const attemptedIds = new Set<string>();
  for (const job of nightJobs) {
    if (storedJobState(roundRecords, job.id) !== undefined || isTerminal(roundRecords, job.id)) {
      attemptedIds.add(job.id);
    }
  }
  const startRound = lastFinishedRound(roundRecords) + 1;
  let activeRound = startRound;
  let roundsRun = 0;
  let roundRanJob = false;
  let deadlineStoppedRound = false;
  let latestRecords: CheckpointRecord[] = roundRecords;
  const addNightJobs = (jobs: readonly Job[]): void => {
    for (const job of jobs) {
      if (!nightJobs.some((known) => known.id === job.id)) {
        nightJobs.push(job);
      }
    }
  };
  /** The fix-round dependencies for one pass over the rounds, starting at round <start>. */
  const buildRoundDeps = (start: number): FixRoundsDeps => ({
      hasRoomForTry: () => {
        const nowMs = context.now().getTime();
        if (nowMs >= deadlineMs || (deadlineMs - nowMs) / 60000 < needMinutes) {
          if (roundRanJob) {
            deadlineStoppedRound = true;
          }
          return false;
        }
        return true;
      },
      underJobCap: () => attemptedIds.size < maxJobs,
      triage: async () => {
        try {
          return await context.steps.triage({
            repoPath: context.patientPath,
            config: context.config,
            env: context.env,
            logger: context.logger,
            checkpoints: undefined,
            now: context.now,
          });
        } catch (error) {
          await context.logger.log({
            agent: NIGHT_AGENT,
            event: "night.round.failed",
            detail: { round: activeRound, reason: describe(error) },
          });
          throw new RoundPlanCrash();
        }
      },
      plan: async (vitals) => {
        try {
          const planned = await context.steps.planner({
            vitals: await plannerVitals(context, vitals),
            logger: context.logger,
            checkpoints: undefined,
            env: context.env,
            plannerRunner: context.plannerRunner,
          });
          return fitCoverageJobs(planned, maxJobs - attemptedIds.size);
        } catch (error) {
          await context.logger.log({
            agent: NIGHT_AGENT,
            event: "night.round.failed",
            detail: { round: activeRound, reason: describe(error) },
          });
          throw new RoundPlanCrash();
        }
      },
      triedDoneConditions: () => {
        const tried = new Set<string>();
        for (const job of nightJobs) {
          tried.add(normalizeDoneCondition(job.doneCondition));
        }
        return tried;
      },
      existingIds: () => nightJobs.map((job) => job.id),
      loadRound: async (round) => {
        activeRound = round;
        const records = await context.checkpoints.load();
        const jobs = roundJobsFromRecords(records, round);
        if (jobs !== undefined) {
          addNightJobs(jobs);
        }
        return jobs;
      },
      saveRound: async (round, jobs) => {
        activeRound = round;
        addNightJobs(jobs);
        await context.checkpoints.markStep(ROUNDS_JOB_ID, roundStepName(round), "done", undefined, jobs);
      },
      runJob: async (job) => {
        roundRanJob = true;
        const records = await context.checkpoints.load();
        if (isTerminal(records, job.id)) {
          return;
        }
        await runPlannedJob(job, storedJobState(records, job.id), context, deadlineMs, needMinutes);
        attemptedIds.add(job.id);
        latestRecords = await context.checkpoints.load();
      },
      secondPass: async (jobs) => {
        const records = await context.checkpoints.load();
        for (const job of jobs) {
          const state = storedJobState(records, job.id);
          if (!isSecondPassJob(state)) {
            continue;
          }
          const nowMs = context.now().getTime();
          if (nowMs >= deadlineMs) {
            continue;
          }
          const minutesLeft = (deadlineMs - nowMs) / 60000;
          if (minutesLeft < needMinutes) {
            await context.logger.log({
              agent: NIGHT_AGENT,
              event: "night.time_left",
              job: job.id,
              detail: { minutesLeft: Math.round(minutesLeft), needMinutes, jobId: job.id, attempt: 3 },
            });
            continue;
          }
          await runSecondPassRetry(job, state, context, deadlineMs, needMinutes);
        }
        latestRecords = await context.checkpoints.load();
      },
      outcome: (jobs) => {
        let merged = 0;
        let needsHuman = 0;
        let noSafeFix = 0;
        for (const job of jobs) {
          const state = storedJobState(latestRecords, job.id);
          if (state?.status === "merged") {
            merged += 1;
          } else if (state?.status === "needs_human") {
            needsHuman += 1;
          } else if (state?.status === "no_safe_fix") {
            noSafeFix += 1;
          }
        }
        return { merged, needsHuman, noSafeFix };
      },
      log: async (event, detail) => {
        await context.logger.log({ agent: NIGHT_AGENT, event, detail });
        if (event === "night.round.finished" && typeof detail === "object" && detail !== null) {
          const round = (detail as { round?: unknown }).round;
          if (typeof round === "number") {
            await context.checkpoints.markStep(
              ROUNDS_JOB_ID,
              `${roundStepName(round)}-finished`,
              "done",
              undefined,
              detail,
            );
          }
        }
      },
      startRound: start,
  });
  try {
    const { rounds } = await runFixRounds(buildRoundDeps(startRound));
    roundsRun += rounds;
  } catch (error) {
    if (!(error instanceof RoundPlanCrash)) {
      throw error;
    }
  }
  if (reason === "plan_complete" && deadlineStoppedRound) {
    reason = "deadline";
  }

  // Watch: after the fix rounds planned no new jobs, keep an eye on the patient
  // until the deadline leaves no more room. The room check reserves the watch
  // wait, the after-vitals budget and one job's need. A night that stopped at
  // the job cap never watches; a watch that runs ends near the deadline.
  let watches = 0;
  let watchChanges = 0;
  const hasRoomForWatch = (): boolean => {
    const minutesLeft = (deadlineMs - context.now().getTime()) / 60000;
    return minutesLeft > watchMinutes + afterVitalsMinutes + needMinutes;
  };
  if (reason !== "NIGHT_MAX_JOBS" && hasRoomForWatch()) {
    const watchResult = await runWatch({
      hasRoomForWatch,
      waitMinutes: watchMinutes,
      sleep: options.sleep ?? sleepMilliseconds,
      check: async (): Promise<WatchCheck> => {
        const fresh = await context.steps.triage({
          repoPath: context.patientPath,
          config: context.config,
          env: context.env,
          logger: context.logger,
          checkpoints: undefined,
          now: context.now,
        });
        const auditCounts = fresh.audit.counts;
        const auditTotal = auditCounts.info + auditCounts.low + auditCounts.moderate + auditCounts.high + auditCounts.critical;
        const sonarIssues = fresh.sonar.status === "ok" ? fresh.sonar.issues.length : 0;
        const remote = await context.gitRunner(["ls-remote", "origin", context.config.targetBranch], context.patientPath);
        if (remote.exitCode !== 0) {
          throw new Error(`git ls-remote failed${remote.exitCode === null ? "" : ` with code ${remote.exitCode}`}: ${remote.stderr.trim()}`);
        }
        const firstLine = remote.stdout.split("\n")[0] ?? "";
        const upstreamHead = firstLine.trim().split(/\s+/)[0] ?? "";
        return { auditTotal, sonarIssues, upstreamHead };
      },
      fixRound: async () => {
        const knownIds = new Set(nightJobs.map((job) => job.id));
        const start = lastPlannedRound(await context.checkpoints.load()) + 1;
        try {
          const { rounds: extraRounds } = await runFixRounds(buildRoundDeps(start));
          roundsRun += extraRounds;
        } catch (error) {
          if (!(error instanceof RoundPlanCrash)) {
            throw error;
          }
        }
        const newJobs = nightJobs.filter((job) => !knownIds.has(job.id)).length;
        return { newJobs };
      },
      log: async (event, detail) => {
        await context.logger.log({ agent: NIGHT_AGENT, event, detail });
      },
      minutesLeft: () => Math.floor((deadlineMs - context.now().getTime()) / 60000),
    });
    watches = watchResult.watches;
    watchChanges = watchResult.changes;
    reason = "deadline";
  }

  const finalRecords = await checkpoints.load();
  const counts = countJobs(finalRecords, [...plan.jobs, ...allSavedRoundJobs(finalRecords)]);

  // Re-measure vitals after merges ("after" vitals)
  // Whenever at least one job merged, regardless of finish reason.
  // Bounded by LAZARUS_AFTER_VITALS_MINUTES.
  if (counts.jobsMerged > 0) {
    const beforeReMeasure = context.now().getTime();
    const afterVitalsDeadline = beforeReMeasure + afterVitalsMinutes * 60 * 1000;
    try {
      const afterVitals = await context.steps.triage({
        repoPath: context.patientPath,
        config: context.config,
        env: context.env,
        logger: context.logger,
        checkpoints: undefined,
        now: context.now,
      });
      const afterReMeasure = context.now().getTime();
      if (afterReMeasure > afterVitalsDeadline) {
        throw new Error(`timed out after ${afterVitalsMinutes} minutes`);
      }
      // Log with phase "after" so the nurse can distinguish it from the baseline.
      await context.logger.log({
        agent: "triage",
        event: "triage.vitals",
        job: "triage-after",
        detail: { ...afterVitals, phase: "after" },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await context.logger.log({
        agent: NIGHT_AGENT,
        event: "night.vitals.after_failed",
        detail: { reason: message },
      });
      // Finish the night as today; the missing "after" vitals will show as "not re-measured".
    }
  }

  const summary: NightSummary = { reason, ...counts, rounds: roundsRun, watches, changes: watchChanges, runStamp: logger.runStamp };
  await checkpoints.markStep(NIGHT_AGENT, "finished", "done", undefined, summary);
  await logger.log({ agent: NIGHT_AGENT, event: "night.finished", detail: summary });
  await logger.flush();
  await flushListenersWithCap(logger);
  return summary;
}

/**
 * Where the no-safe-fix memory lives: LAZARUS_STATE_DIR when set, else the
 * night's own state directory — the same place the lessons file lives.
 */
function noSafeFixStateDir(context: NightContext): string {
  const configured = (context.env.LAZARUS_STATE_DIR ?? "").trim();
  return configured === "" ? path.join(context.logger.runsDir, "state") : configured;
}

/**
 * Remembers the findings a no_safe_fix job pointed at, so later plans leave
 * them to the crew's memory instead of planning them again. A memory that
 * cannot be written never fails the night: the job is already terminal and
 * the log carries the refusal either way.
 */
async function rememberJobNoSafeFix(context: NightContext, job: Job, reason: string): Promise<void> {
  try {
    await rememberNoSafeFix(job, reason, {
      nightId: context.checkpoints.runId,
      stateDir: noSafeFixStateDir(context),
      patientPath: context.patientPath,
    });
  } catch (error) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "night.no_safe_fix_memory_failed",
      job: job.id,
      detail: { reason: describe(error) },
    });
  }
}

/**
 * The vitals for one planner call: the findings the crew already knows have
 * no safe fix are taken out of vitals.sonar.issues, so the planner never
 * plans them again. The matching sonar metrics fall by the number of issues
 * taken out, per issue type, so the planner's per-metric fallback stays quiet
 * instead of planning work the memory already owns. The log and the report
 * keep the complete vitals; only the planner sees the reduced copy. Logs one
 * planner.known_no_safe_fix event for every plan that had something taken out.
 */
async function plannerVitals(context: NightContext, vitals: PatientVitals): Promise<PatientVitals> {
  if (vitals.sonar.status !== "ok") {
    return vitals;
  }
  const paired = vitals.sonar.issues.map((issue) => ({
    issue,
    finding: { file: issue.filePath, rule: issue.rule, line: issue.line },
  }));
  const { open, known } = await splitKnownNoSafeFix(paired.map((pair) => pair.finding), {
    stateDir: noSafeFixStateDir(context),
    patientPath: context.patientPath,
  });
  if (known.length === 0) {
    return vitals;
  }
  const openFindings = new Set(open);
  const openIssues = paired.filter((pair) => openFindings.has(pair.finding)).map((pair) => pair.issue);
  const removedIssues = paired.filter((pair) => !openFindings.has(pair.finding)).map((pair) => pair.issue);
  await context.logger.log({
    agent: "planner",
    event: "planner.known_no_safe_fix",
    detail: { findings: known.map(({ file, rule, reason, nightId }) => ({ file, rule, reason, nightId })) },
  });
  return {
    ...vitals,
    sonar: {
      ...vitals.sonar,
      issues: openIssues,
      metrics: lowerMetricsForRemoved(vitals.sonar.metrics, removedIssues),
    },
  };
}

/** The metric one Sonar issue type lowers when its issue leaves the planner's list. */
const REMOVED_ISSUE_METRIC: Record<SonarIssue["type"], "bugs" | "vulnerabilities" | "codeSmells"> = {
  VULNERABILITY: "vulnerabilities",
  CODE_SMELL: "codeSmells",
  BUG: "bugs",
};

/**
 * Lowers each metric a taken-out issue matches by one: a known finding is no
 * longer work the Planner should plan, so its metric count falls with it and
 * the per-metric fallback stays quiet. A metric the patient reports as null
 * stays null; no count falls below zero.
 */
function lowerMetricsForRemoved(metrics: SonarMetrics, removed: readonly SonarIssue[]): SonarMetrics {
  const lowered: SonarMetrics = { ...metrics };
  for (const issue of removed) {
    const field = REMOVED_ISSUE_METRIC[issue.type];
    const value = lowered[field];
    if (value !== null) {
      lowered[field] = Math.max(0, value - 1);
    }
  }
  return lowered;
}

async function triageOnce(context: NightContext): Promise<PatientVitals> {
  const records = await context.checkpoints.load();
  if (TRIAGE_STEPS.every((step) => recordDone(records, TRIAGE_JOB, step))) {
    return vitalsFromCheckpoints(records, context);
  }
  const vitals = await context.steps.triage({
    repoPath: context.patientPath,
    config: context.config,
    env: context.env,
    logger: context.logger,
    checkpoints: context.checkpoints,
    now: context.now,
  });
  // Injected planners/triages have the same durable contract as the real steps.
  for (const step of TRIAGE_STEPS) {
    if (!context.checkpoints.isDone(TRIAGE_JOB, step)) {
      await context.checkpoints.markStep(TRIAGE_JOB, step, "done", undefined, vitals[step]);
    }
  }
  // Run the triage diagnosis (Omega agent) once per night and store in checkpoint.
  const diagRecords = await context.checkpoints.load();
  if (!diagRecords.some((r) => r.jobId === TRIAGE_JOB && r.step === TRIAGE_DIAGNOSIS_STEP && r.status === "done")) {
    const triageOptions: TriageAgentOptions = {
      env: context.env,
      logger: context.logger,
    };
    if (context.triageRunner !== undefined) {
      triageOptions.runAgent = await context.triageRunner(context.env);
    }
    // diagnoseWithAgent logs the triage.diagnosis event itself when given the logger.
    const { diagnosis } = await diagnoseWithAgent({ vitals }, triageOptions);
    await context.checkpoints.markStep(TRIAGE_JOB, TRIAGE_DIAGNOSIS_STEP, "done", undefined, diagnosis);
  }
  return vitals;
}

/**
 * Logs the jobs the night will try, so tickets exist for them, on a fresh
 * night or a resumed one: never more than the night's own job cap.
 */
async function logPlannerPlan(context: NightContext, plan: Plan, maxJobs: number): Promise<void> {
  await context.logger.log({
    agent: "planner",
    event: "planner.plan",
    detail: {
      jobs: plan.jobs
        .slice(0, maxJobs)
        .map(({ id, title, concern, doneCondition }) => ({ id, title, concern, doneCondition })),
    },
  });
}

async function planOnce(context: NightContext, vitals: PatientVitals, maxJobs: number): Promise<Plan> {
  const records = await context.checkpoints.load();
  const previous = records.find(
    (record) => record.jobId === PLANNER_JOB && record.step === PLANNER_STEP && record.status === "done",
  );
  const saved = asPlan(previous?.detail);
  if (saved !== undefined) {
    const fitted = fitCoverageJobs(saved, maxJobs - attemptedJobs(records, saved.jobs));
    await logPlannerPlan(context, fitted, maxJobs);
    return fitted;
  }
  const planned = await context.steps.planner({
    vitals: await plannerVitals(context, vitals),
    logger: context.logger,
    checkpoints: context.checkpoints,
    env: context.env,
    plannerRunner: context.plannerRunner,
  });
  const plan = fitCoverageJobs(planned, maxJobs - attemptedJobs(records, planned.jobs));
  if (!context.checkpoints.isDone(PLANNER_JOB, PLANNER_STEP)) {
    await context.checkpoints.markStep(PLANNER_JOB, PLANNER_STEP, "done", undefined, plan);
  }
  await logPlannerPlan(context, plan, maxJobs);
  return plan;
}

	/**
	 * Drops the coverage jobs when the night has no room for them: a coverage
	 * job rides along only when at least one job slot is left after every other
	 * planned job, so a coverage job never pushes out a repair job.
	 */
	function fitCoverageJobs(plan: Plan, slotsLeft: number): Plan {
	  const coverageCount = plan.jobs.filter((job) => job.concern === "coverage").length;
	  if (coverageCount === 0 || slotsLeft > plan.jobs.length - coverageCount) {
	    return plan;
	  }
	  return { ...plan, jobs: plan.jobs.filter((job) => job.concern !== "coverage") };
	}

	/**
	 * Keeps the latest verified test counts as the night's newest baseline: when
	 * a merge ended with passing or failing counts or failing names that differ
	 * from what the night recorded, the "tests-latest" checkpoint carries the new
	 * numbers, and every later comparison reads it before the triage "tests"
	 * step. Unparseable counts leave the baseline as it is.
	 */
	async function recordTestsLatest(context: NightContext, verification: VerificationResult): Promise<void> {
	  const passed = verification.tests.passed;
	  const failed = verification.tests.failed;
	  if (passed === null || failed === null) {
	    return;
	  }
	  const records = await context.checkpoints.load();
	  const baseline =
	    records.find((record) => record.jobId === TRIAGE_JOB && record.step === "tests-latest" && record.status === "done") ??
	    records.find((record) => record.jobId === TRIAGE_JOB && record.step === "tests" && record.status === "done");
	  const detail = baseline?.detail as { passed?: unknown; failed?: unknown; failedNames?: unknown } | undefined;
	  const sortedNames = (names: unknown): string[] =>
	    Array.isArray(names)
	      ? names.filter((n): n is string => typeof n === "string").slice().sort((a, b) => a.localeCompare(b))
	      : [];
	  const baselineNames = sortedNames(detail?.failedNames);
	  const latestNames = sortedNames(verification.failedNames);
	  const unchanged =
	    baseline !== undefined &&
	    detail?.passed === passed &&
	    detail?.failed === failed &&
	    baselineNames.length === latestNames.length &&
	    baselineNames.every((name, index) => name === latestNames[index]);
	  if (unchanged) {
	    return;
	  }
	  await context.checkpoints.markStep(TRIAGE_JOB, "tests-latest", "done", undefined, {
	    passed,
	    failed,
	    failedNames: verification.failedNames ?? [],
	    ...(verification.coverage === null ? {} : { coverage: verification.coverage }),
	  });
	}

/** The attempt number the second-pass retry runs: a real third attempt. */
const SECOND_PASS_ATTEMPT = 3;

/**
 * True when the second pass retries this state with a third attempt: a
 * needs_human job below attempt three that failed at surgeon, policy,
 * verification or gate stage. The attempt number alone bounds the retries:
 * a job that finished attempt three never qualifies again, even after a
 * crash and resume.
 */
function isSecondPassJob(state: StoredJobState | undefined): boolean {
  if (state?.status !== "needs_human" || state.attempt >= SECOND_PASS_ATTEMPT) {
    return false;
  }
  const stage = state.lastRejectionStage;
  return stage === "surgeon" || stage === "policy" || stage === "verification" || stage === "gate";
}

/**
 * Runs one second-pass retry: exactly one attempt with the attempt number
 * three, for the Surgeon, the Verifier, the Gate and the merge, with the
 * previous failure reasons in the prompt. The attempt number alone bounds it:
 * the job ends merged, no_safe_fix or needs_human with attempt three, and a
 * crash mid-way resumes attempt three from its own checkpoints, never an
 * attempt four.
 */
async function runSecondPassRetry(
  job: Job,
  saved: StoredJobState | undefined,
  context: NightContext,
  deadlineMs: number,
  needMinutes: number,
): Promise<void> {
  const retry: StoredJobState = {
    status: "retry",
    attempt: SECOND_PASS_ATTEMPT - 1,
    reasons: saved?.reasons ?? [],
  };
  await runPlannedJob(job, retry, context, deadlineMs, needMinutes);
}

/**
 * Checks if a job's done condition is already satisfied in the patient checkout.
 * Returns true if the condition passes (job is already done), false if it fails
 * or errors (job needs to run), and throws only on unexpected errors.
 */
async function preCheckJob(job: Job, context: NightContext): Promise<boolean> {
  const condition = job.doneCondition.trim();
  if (TARGET_TESTS_DONE_CONDITION.test(condition)) {
  	return await preCheckTargetTests(job, context, condition);
  }
  const isAuditCondition = condition.startsWith("npm audit reports no advisories for");
  const isOutdatedCondition = condition.startsWith("npm outdated no longer lists");
  if (!isAuditCondition && !isOutdatedCondition) {
    return false; // Not a pre-checkable condition
  }

  const worktreePath = context.patientPath;

  // Run the patient install command in the patient checkout
  const hasLockfile = await fileExists(path.join(worktreePath, "package-lock.json"));
  const installCmd = patientInstallCommand(context.env, hasLockfile);
  const installOutcome = await context.commandRunner(installCmd.file, installCmd.args, worktreePath);
  if (installOutcome.exitCode !== 0) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.install_failed",
      job: job.id,
      detail: { condition, exitCode: installOutcome.exitCode },
    });
    return false; // Install failed, run the job
  }

  // Build a minimal DoneConditionContext for checkDoneCondition
  const doneConditionContext: DoneConditionContext = {
    build: { command: null, exitCode: null, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 0, failed: 0, coverage: null },
    worktreePath,
    runner: context.commandRunner,
    env: context.env,
  };

  try {
    const result = await checkDoneCondition(job, doneConditionContext);
    if (result.passed) {
      await context.logger.log({
        agent: NIGHT_AGENT,
        event: "job.already_done",
        job: job.id,
        detail: { condition },
      });
      return true;
    }
  } catch (error) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.error",
      job: job.id,
      detail: { condition, error: error instanceof Error ? error.message : String(error) },
    });
    return false; // Error during check, run the job
  }

  return false; // Condition not met
}

/**
 * Pre-checks a target-test done condition: one test run in the patient
 * checkout, which carries every merged fix so far. When none of the job's
 * target tests fail any more, an earlier job fixed the shared cause and the
 * job is already done. A timeout, names that cannot be read while the run
 * exits non-zero, or a run that cannot confirm enough assertions ran leave
 * the job to run as normal: a crashed process must never look like a fix.
 */
async function preCheckTargetTests(job: Job, context: NightContext, condition: string): Promise<boolean> {
  const targets = job.targetTests;
  if (targets === undefined || targets.length === 0) {
    return false; // Nothing to compare against; run the job.
  }
  const worktreePath = context.patientPath;
  const hasLockfile = await fileExists(path.join(worktreePath, "package-lock.json"));
  const installCmd = patientInstallCommand(context.env, hasLockfile);
  const installOutcome = await context.commandRunner(installCmd.file, installCmd.args, worktreePath);
  if (installOutcome.exitCode !== 0) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.install_failed",
      job: job.id,
      detail: { condition, exitCode: installOutcome.exitCode },
    });
    return false; // Install failed, run the job
  }
  const testCmd = patientTestCommand(context.env);
  const testOutcome = await context.commandRunner(testCmd.file, testCmd.args, worktreePath);
  if (testOutcome.timedOut === true) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.error",
      job: job.id,
      detail: { condition, error: "the test run timed out" },
    });
    return false; // Timed out, run the job
  }
  const output = `${testOutcome.stdout}\n${testOutcome.stderr}`;
  // The same two rules as the Verifier: enough assertions ran, and the target
  // tests are compared with the failures by count. A run that cannot confirm
  // both leaves the job to run as normal.
  const counts = parseTestOutput(output);
  if (counts === undefined) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.error",
      job: job.id,
      detail: { condition, error: "the test run reported no test counts" },
    });
    return false; // Crashed run, run the job
  }
  // The baseline total the triage "tests" checkpoint recorded, when both of
  // its counts are numbers.
  const triageRecords = await context.checkpoints.load();
  const triageTests = triageRecords.find(
    (entry) => entry.jobId === TRIAGE_JOB && entry.step === "tests" && entry.status === "done",
  );
  const detail = triageTests?.detail as { passed?: unknown; failed?: unknown } | undefined;
  const baselinePassed = detail?.passed;
  const baselineFailed = detail?.failed;
  const baselineTotal =
    typeof baselinePassed === "number" && typeof baselineFailed === "number" ? baselinePassed + baselineFailed : null;
  const ranAssertions = (counts.passed ?? 0) + (counts.failed ?? 0);
  if (baselineTotal !== null && ranAssertions < baselineTotal) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.error",
      job: job.id,
      detail: {
        condition,
        error: `only ${ranAssertions} of ${baselineTotal} baseline assertions ran, so the result cannot be trusted`,
      },
    });
    return false; // Too few assertions ran, run the job
  }
  const failedNames = parseFailedTestNames(output);
  if (failedNames.length === 0 && testOutcome.exitCode !== 0) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.precheck.error",
      job: job.id,
      detail: { condition, error: "failing test names could not be read" },
    });
    return false; // Names unreadable on a failed run, run the job
  }
  const failingCounts = new Map<string, number>();
  for (const name of failedNames) {
    const key = canonicalTestName(name);
    failingCounts.set(key, (failingCounts.get(key) ?? 0) + 1);
  }
  let stillFailing = false;
  for (const target of targets) {
    const key = canonicalTestName(target);
    const left = failingCounts.get(key) ?? 0;
    if (left > 0) {
      stillFailing = true;
      failingCounts.set(key, left - 1);
    }
  }
  if (stillFailing) {
    return false; // Target tests still fail; run the job
  }
  await context.logger.log({
    agent: NIGHT_AGENT,
    event: "job.already_done",
    job: job.id,
    detail: { condition },
  });
  return true;
}

async function runPlannedJob(
  job: Job,
  saved: StoredJobState | undefined,
  context: NightContext,
  deadlineMs: number,
  needMinutes: number,
): Promise<void> {
  // Pre-check for audit/outdated jobs: if the condition is already satisfied in the
  // patient checkout (which has all previously merged jobs), skip the Surgeon.
  if (saved === undefined) {
    const alreadyDone = await preCheckJob(job, context);
    if (alreadyDone) {
      const done: StoredJobState = { status: "already_done", attempt: 1, reasons: [] };
      await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", undefined, done);
      return;
    }
  }

  let attempt = saved?.status === "retry" ? saved.attempt + 1 : (saved?.attempt ?? 1);
  let reasons = saved?.reasons ?? [];
  let lastFailureStage: string | undefined;
  if (saved === undefined) {
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.started",
      job: job.id,
      detail: { title: job.title, branch: job.branch },
    });
  }

  while (attempt <= SECOND_PASS_ATTEMPT) {
    const running: StoredJobState = { status: "running", attempt, reasons };
    await context.checkpoints.markStep(NIGHT_AGENT, job.id, "running", undefined, running);
    const promptJob = attempt === 1 ? job : withFailureReasons(job, reasons);
    const outcome = await runAttempt(promptJob, attempt, context);
    lastFailureStage = outcome.failure?.stage;
    if (outcome.noSafeFix !== undefined) {
      // The Surgeon declared the fix unsafe: terminal, no retry and no second pass.
      const noSafeFix: StoredJobState = { status: "no_safe_fix", attempt, reasons: [outcome.noSafeFix] };
      await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", undefined, noSafeFix);
      await context.logger.log({
        agent: NIGHT_AGENT,
        event: "job.no_safe_fix",
        job: job.id,
        detail: { jobId: job.id, reason: outcome.noSafeFix },
      });
      await rememberJobNoSafeFix(context, job, outcome.noSafeFix);
      return;
    }
    if (outcome.failure === undefined) {
      const merged: StoredJobState = {
        status: "merged",
        attempt,
        commitSha: outcome.merge.commitSha,
      };
      await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", outcome.merge.commitSha, merged);
      return;
    }

    reasons = outcome.failure.reasons;
    if (attempt === 1) {
      const nowMs = context.now().getTime();
      if (nowMs >= deadlineMs) {
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "night.time_left",
          job: job.id,
          detail: { minutesLeft: 0, needMinutes, jobId: job.id, attempt: 2 },
        });
        const needsHuman: StoredJobState = {
          status: "needs_human",
          attempt: 2,
          reasons: [...reasons, "no time left for a retry"],
          lastRejectionStage: lastFailureStage,
        };
        await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", undefined, needsHuman);
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "job.needs_human",
          job: job.id,
          detail: { attempts: 2, reasons: needsHuman.reasons, lastRejectionStage: lastFailureStage },
        });
        return;
      }
      const minutesLeft = (deadlineMs - nowMs) / 60000;
      if (minutesLeft < needMinutes) {
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "night.time_left",
          job: job.id,
          detail: { minutesLeft: Math.round(minutesLeft), needMinutes, jobId: job.id, attempt: 2 },
        });
        const needsHuman: StoredJobState = {
          status: "needs_human",
          attempt: 2,
          reasons: [...reasons, "no time left for a retry"],
          lastRejectionStage: lastFailureStage,
        };
        await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", undefined, needsHuman);
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "job.needs_human",
          job: job.id,
          detail: { attempts: 2, reasons: needsHuman.reasons },
        });
        return;
      }
      const retry: StoredJobState = { status: "retry", attempt, reasons };
      await context.checkpoints.markStep(NIGHT_AGENT, job.id, "failed", undefined, retry);
      attempt = 2;
      continue;
    }

    const needsHuman: StoredJobState = { status: "needs_human", attempt, reasons, lastRejectionStage: lastFailureStage };
    await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", undefined, needsHuman);
    await context.logger.log({
      agent: NIGHT_AGENT,
      event: "job.needs_human",
      job: job.id,
      detail: { attempts: attempt, reasons, lastRejectionStage: lastFailureStage },
    });
    return;
  }

  // A corrupt/manual checkpoint beyond the third attempt must never create another retry.
  const needsHuman: StoredJobState = { status: "needs_human", attempt, reasons, lastRejectionStage: lastFailureStage };
  await context.checkpoints.markStep(NIGHT_AGENT, job.id, "done", undefined, needsHuman);
  await context.logger.log({
    agent: NIGHT_AGENT,
    event: "job.needs_human",
    job: job.id,
    detail: { attempts: 2, reasons, lastRejectionStage: lastFailureStage },
  });
}

type AttemptOutcome =
  | { merge: MergeResult; failure?: undefined; noSafeFix?: undefined }
  | { merge?: undefined; failure?: undefined; noSafeFix: string }
  | { merge?: undefined; failure: { stage: string; reasons: string[] }; noSafeFix?: undefined };

async function runAttempt(job: Job, attempt: number, context: NightContext): Promise<AttemptOutcome> {
  let surgeon: SurgeonResult;
  try {
    surgeon = await context.steps.surgeon({
      job,
      patientPath: context.patientPath,
      workspaceDir: context.workspaceDir,
      targetBranch: context.config.targetBranch,
      env: context.env,
      logger: context.logger,
      checkpoints: context.checkpoints,
      runsDir: context.logger.runsDir,
      now: context.now,
      gitRunner: context.gitRunner,
      attempt,
    });
  } catch (error) {
    return rejectAttempt(context, job, "surgeon", [describe(error)]);
  }
  // A no_change whose answer file carries a "no safe fix: ..." line is the Surgeon's
  // declared refusal of an unsafe fix: it ends the job, it is not a failure to retry.
  if (surgeon.status === "no_change") {
    const noSafeFix = await readNoSafeFixLine(surgeon.answerPath);
    if (noSafeFix !== null) {
      return { noSafeFix };
    }
  }
  // No-change after a rejected first try: if attempt 2+ and branch has commits beyond base,
  // the work from the earlier try is still there - send it to verification instead of rejecting.
  if (surgeon.status === "no_change" && surgeon.commitSha === null && attempt >= 2) {
    const git = context.gitRunner;
    const worktreePath = path.join(context.workspaceDir ?? "workspace", "worktrees", job.id);
    const status = await git(["status", "--porcelain"], worktreePath);
    if (status.exitCode === 0 && status.stdout.trim() !== "") {
      // Has uncommitted changes - treat as soft exit
      const commit = await context.gitRunner(["commit", "-m", `job ${job.id}: ${job.title}`, `--author=${SURGEON_AUTHOR}`], worktreePath);
      // Need to get the commit sha
      const head = await context.gitRunner(["rev-parse", "HEAD"], worktreePath);
      const commitSha = head.stdout.trim();
      surgeon = { ...surgeon, status: "committed", commitSha };
      await context.logger.log({
        agent: "surgeon",
        event: "surgeon.committed",
        job: job.id,
        detail: { commitSha },
      });
    } else {
      // Check if branch has commits beyond its base branch
      const baseBranch = context.config.targetBranch;
      const revList = await git(["rev-list", "--count", `${baseBranch}..${job.branch}`], context.patientPath);
      if (revList.exitCode === 0 && revList.stdout.trim() !== "" && Number.parseInt(revList.stdout.trim(), 10) > 0) {
        const commitsAhead = Number.parseInt(revList.stdout.trim(), 10);
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "job.reverify_existing",
          job: job.id,
          detail: { jobId: job.id, attempt, commits: commitsAhead },
        });
        // Get the latest commit on the job branch
        const head = await git(["rev-parse", job.branch], context.patientPath);
        if (head.exitCode === 0 && head.stdout.trim() !== "") {
          surgeon = { ...surgeon, status: "committed", commitSha: head.stdout.trim() };
        }
      }
    }
  }
  if (surgeon.status !== "committed" || surgeon.commitSha === null) {
    const reason = surgeon.error ?? `Surgeon ended with status ${surgeon.status}`;
    return rejectAttempt(context, job, "surgeon", [reason]);
  }

  let verification: VerificationResult;
  try {
    verification = await context.steps.verifier({
      job,
      commitSha: surgeon.commitSha,
      workspaceDir: context.workspaceDir,
      env: context.env,
      logger: context.logger,
      checkpoints: context.checkpoints,
      gitRunner: context.gitRunner,
      attempt,
      runsDir: context.logger.runsDir,
      runId: context.checkpoints.runId,
      targetBranch: context.config.targetBranch,
    });
  } catch (error) {
    return rejectAttempt(context, job, "verification", [describe(error)]);
  }
  if (!verification.passed) {
    return { failure: { stage: "verification", reasons: verification.reasons } };
  }

  let gate: GateResult;
  try {
    gate = await context.steps.gate({
      job,
      workspaceDir: context.workspaceDir,
      env: context.env,
      logger: context.logger,
      checkpoints: context.checkpoints,
      attempt,
      runId: context.checkpoints.runId,
      targetPath: context.patientPath,
    });
  } catch (error) {
    return rejectAttempt(context, job, "gate", [describe(error)]);
  }
  if (!gate.passed) {
    return { failure: { stage: "gate", reasons: gate.reasons } };
  }

  try {
    const merge = await context.steps.merge({
      job,
      verification,
      gate,
      commitSha: surgeon.commitSha,
      targetBranch: context.config.targetBranch,
      targetPath: context.patientPath,
      workspaceDir: context.workspaceDir,
      env: context.env,
      gitRunner: context.gitRunner,
      logger: context.logger,
      checkpoints: context.checkpoints,
      attempt,
    });
    if (!merge.passed) {
      return { failure: { stage: "merge", reasons: merge.reasons } };
    }
    // The merge changed the patient: keep the verified counts as the baseline
    // for the next job when they differ from what the night recorded.
    await recordTestsLatest(context, verification);
    // A partly fixed target-test job must not hide behind its merge: the note
    // says what is left, and the next fix round plans what remains.
    for (const note of verification.notes ?? []) {
      if (isPartialFixNote(note)) {
        await context.logger.log({
          agent: NIGHT_AGENT,
          event: "job.partial",
          job: job.id,
          detail: { jobId: job.id, note },
        });
      }
    }
    return { merge };
  } catch (error) {
    return rejectAttempt(context, job, "merge", [describe(error)]);
  }
}

async function rejectAttempt(
  context: NightContext,
  job: Job,
  stage: string,
  reasons: string[],
): Promise<AttemptOutcome> {
  // Surgeon and thrown-step failures have no agent-level rejection event.
  return logRejection(context, job, stage, reasons);
}

function logRejection(
  context: NightContext,
  job: Job,
  stage: string,
  reasons: string[],
): Promise<AttemptOutcome> {
  const failure = { stage, reasons };
  return context.logger
    .log({ agent: NIGHT_AGENT, event: "job.rejected", job: job.id, detail: failure })
    .then(() => ({ failure }));
}

export function withFailureReasons(job: Job, reasons: readonly string[]): Job {
  const retryPrompt = [
    job.tirionPrompt,
    "",
    "The previous attempt failed for these reasons:",
    ...reasons.map((reason) => `- ${reason}`),
  ];
  const ranOutOfTime = reasons.some((r) => r.includes("ran out of time"));
  if (ranOutOfTime) {
    retryPrompt.push("Last try ran out of time. Make the package.json change first, install once, then check.");
  }
  retryPrompt.push("Fix these failures in this retry; do not ask a human for input.");
  return { ...job, tirionPrompt: retryPrompt.join("\n") };
}

function vitalsFromCheckpoints(records: CheckpointRecord[], context: NightContext): PatientVitals {
  const detail = (step: (typeof TRIAGE_STEPS)[number]): unknown =>
    records.find((record) => record.jobId === TRIAGE_JOB && record.step === step)?.detail;
  const timestamps = records
    .filter((record) => record.jobId === TRIAGE_JOB)
    .map((record) => record.timestamp)
    .sort((a, b) => a.localeCompare(b));
  return {
    patient: {
      repoUrl: context.config.targetRepoUrl,
      branch: context.config.targetBranch,
      repoPath: context.patientPath,
    },
    install: detail("install") as PatientVitals["install"],
    build: detail("build") as PatientVitals["build"],
    tests: detail("tests") as PatientVitals["tests"],
    audit: detail("audit") as PatientVitals["audit"],
    outdated: detail("outdated") as PatientVitals["outdated"],
    sonar: detail("sonar") as PatientVitals["sonar"],
    recordedAt: timestamps.at(-1) ?? context.now().toISOString(),
  };
}

function asPlan(value: unknown): Plan | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const plan = value as Partial<Plan>;
  return Array.isArray(plan.jobs) && typeof plan.totalFindings === "number" && typeof plan.droppedCount === "number"
    ? (plan as Plan)
    : undefined;
}

function storedJobState(records: CheckpointRecord[], jobId: string): StoredJobState | undefined {
  const detail = records.find((record) => record.jobId === NIGHT_AGENT && record.step === jobId)?.detail;
  if (typeof detail !== "object" || detail === null) {
    return undefined;
  }
  const state = detail as Partial<StoredJobState>;
  const statuses: StoredJobStatus[] = [
    "running",
    "retry",
    "merged",
    "needs_human",
    "skipped",
    "already_done",
    "no_safe_fix",
  ];
  return statuses.includes(state.status as StoredJobStatus) && typeof state.attempt === "number"
    ? (state as StoredJobState)
    : undefined;
}

function isTerminal(records: CheckpointRecord[], jobId: string): boolean {
  const state = storedJobState(records, jobId);
  if (
    state?.status === "merged" ||
    state?.status === "needs_human" ||
    state?.status === "skipped" ||
    state?.status === "no_safe_fix"
  ) {
    return true;
  }
  return records.some(
    (record) =>
      record.jobId === MERGE_AGENT &&
      (record.step === jobId || record.step.startsWith(`${jobId}:attempt:`)) &&
      record.status === "done",
  );
}

function attemptedJobs(records: CheckpointRecord[], jobs: readonly Job[]): number {
  return jobs.filter((job) => {
    const state = storedJobState(records, job.id);
    return state !== undefined || isTerminal(records, job.id);
  }).length;
}

function countJobs(records: CheckpointRecord[], jobs: readonly Job[]): Omit<NightSummary, "reason" | "runStamp" | "rounds" | "watches" | "changes"> {
  let jobsMerged = 0;
  let jobsNeedsHuman = 0;
  let jobsSkipped = 0;
  let jobsAlreadyDone = 0;
  let jobsNoSafeFix = 0;
  for (const job of jobs) {
    const state = storedJobState(records, job.id);
    if (state?.status === "needs_human") {
      jobsNeedsHuman += 1;
    } else if (state?.status === "no_safe_fix") {
      jobsNoSafeFix += 1;
    } else if (state?.status === "skipped") {
      jobsSkipped += 1;
    } else if (state?.status === "already_done") {
      jobsAlreadyDone += 1;
    } else if (state?.status === "merged" || isTerminal(records, job.id)) {
      jobsMerged += 1;
    }
  }
  return {
    jobsAttempted: attemptedJobs(records, jobs),
    jobsMerged,
    jobsNeedsHuman,
    jobsSkipped,
    jobsAlreadyDone,
    jobsNoSafeFix,
  };
}

/** Matches a saved round's plan step, "round-<n>". */
const ROUND_PLAN_STEP = /^round-(\d+)$/;

/** Signals that a fix round's plan crashed: runNight stops the rounds, not the night. */
class RoundPlanCrash extends Error {}

/** Reads a round's saved jobs from a checkpoint detail, or undefined when it is not a job list. */
function asJobs(value: unknown): Job[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const jobs: Job[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null) {
      return undefined;
    }
    const job = entry as Partial<Job>;
    if (
      typeof job.id !== "string" ||
      typeof job.title !== "string" ||
      typeof job.doneCondition !== "string" ||
      typeof job.branch !== "string" ||
      typeof job.tirionPrompt !== "string"
    ) {
      return undefined;
    }
    jobs.push(entry as Job);
  }
  return jobs;
}

/** The jobs saved for one round, or undefined when the round has no saved plan. */
function roundJobsFromRecords(records: CheckpointRecord[], round: number): Job[] | undefined {
  const record = records.find(
    (entry) => entry.jobId === ROUNDS_JOB_ID && entry.step === roundStepName(round) && entry.status === "done",
  );
  return asJobs(record?.detail);
}

/** Every job saved for every round, oldest round first. */
function allSavedRoundJobs(records: CheckpointRecord[]): Job[] {
  const jobs: Job[] = [];
  for (const record of records) {
    if (record.jobId === ROUNDS_JOB_ID && record.status === "done" && ROUND_PLAN_STEP.test(record.step)) {
      const parsed = asJobs(record.detail);
      if (parsed !== undefined) {
        jobs.push(...parsed);
      }
    }
  }
  return jobs;
}

/** The highest round whose night.round.finished was checkpointed, 0 when none. */
function lastFinishedRound(records: CheckpointRecord[]): number {
  let highest = 0;
  for (const record of records) {
    if (record.jobId === ROUNDS_JOB_ID && record.status === "done") {
      const match = /^round-(\d+)-finished$/.exec(record.step);
      if (match !== null) {
        highest = Math.max(highest, Number(match[1]));
      }
    }
  }
  return highest;
}

/** The highest round whose plan was saved under "round-<n>", 0 when none. */
function lastPlannedRound(records: CheckpointRecord[]): number {
  let highest = 0;
  for (const record of records) {
    if (record.jobId === ROUNDS_JOB_ID && record.status === "done") {
      const match = ROUND_PLAN_STEP.exec(record.step);
      if (match !== null) {
        highest = Math.max(highest, Number(match[1]));
      }
    }
  }
  return highest;
}

function resumeDetail(records: CheckpointRecord[]): Record<string, unknown> {
  const savedPlan = asPlan(
    records.find((record) => record.jobId === PLANNER_JOB && record.step === PLANNER_STEP)?.detail,
  );
  const jobs = savedPlan?.jobs ?? [];
  const next = jobs.findIndex((job) => !isTerminal(records, job.id));
  const jobNumber = next < 0 ? jobs.length : next + 1;
  const stepsSkipped = records.filter((record) => record.status === "done").length;
  const message = `resumed at job ${jobNumber} of ${jobs.length}, ${stepsSkipped} steps skipped`;
  return { message, job: jobNumber, totalJobs: jobs.length, stepsSkipped };
}

function previousNightStart(records: CheckpointRecord[]): string | undefined {
  const started = records.find((record) => record.jobId === NIGHT_AGENT && record.step === "started");
  const detail = started?.detail;
  if (typeof detail === "object" && detail !== null && typeof (detail as { startedAt?: unknown }).startedAt === "string") {
    return (detail as { startedAt: string }).startedAt;
  }
  return started?.timestamp;
}

/**
 * Whole seconds between the last event already written to the log file and
 * now, so a restart states its gap openly instead of hiding it. A torn last
 * line, from a kill mid-write, carries no event and is skipped; a file that
 * holds nothing readable answers undefined and the detail drops the field.
 */
async function sinceLastEventSeconds(logger: JsonlLogger, now: () => Date): Promise<number | undefined> {
  let content: string;
  try {
    content = await fs.readFile(logger.jsonlPath, "utf8");
  } catch {
    return undefined;
  }
  const lines = content.split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index].trim();
    if (line === "") {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // The torn tail of a killed write: not an event, look further back.
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) {
      continue;
    }
    const ts = (parsed as { ts?: unknown }).ts;
    if (typeof ts !== "string") {
      continue;
    }
    const lastMs = Date.parse(ts);
    if (!Number.isFinite(lastMs)) {
      continue;
    }
    return Math.floor((now().getTime() - lastMs) / 1000);
  }
  return undefined;
}

function readBudget(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || (name === "NIGHT_MAX_JOBS" && !Number.isInteger(value))) {
    throw new Error(`${name} must be a non-negative ${name === "NIGHT_MAX_JOBS" ? "integer" : "number"}`);
  }
  return value;
}

/** The widest JIRA_MAX_TICKETS a night accepts. */
const JIRA_MAX_TICKETS_LIMIT = 20;

/**
 * Reads JIRA_MAX_TICKETS: a whole number from 1 to 20 caps the tickets one
 * night files; anything else, unset included, uses the default of 4.
 */
export function readJiraMaxTickets(env: NodeJS.ProcessEnv): number {
  const raw = env.JIRA_MAX_TICKETS?.trim();
  const value = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > JIRA_MAX_TICKETS_LIMIT) {
    return DEFAULT_MAX_TICKETS;
  }
  return value;
}

export function readAfterVitalsMinutes(env: NodeJS.ProcessEnv): number {
  const raw = env.LAZARUS_AFTER_VITALS_MINUTES?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_AFTER_VITALS_MINUTES;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw new Error(`LAZARUS_AFTER_VITALS_MINUTES must be a positive integer`);
  }
  return value;
}

export function readVerifyMarginMinutes(env: NodeJS.ProcessEnv): number {
  const raw = env.LAZARUS_VERIFY_MARGIN_MINUTES?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_VERIFY_MARGIN_MINUTES;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
    return DEFAULT_VERIFY_MARGIN_MINUTES;
  }
  return value;
}

function recordDone(records: CheckpointRecord[], jobId: string, step: string): boolean {
  return records.some((record) => record.jobId === jobId && record.step === step && record.status === "done");
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.stat(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

function assertGitOk(outcome: { exitCode: number | null; stderr: string }, command: string): void {
  if (outcome.exitCode !== 0) {
    throw new Error(`${command} failed with code ${outcome.exitCode}: ${outcome.stderr.trim()}`);
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
