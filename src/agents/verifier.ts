import { promises as fs } from "node:fs";
import path from "node:path";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import type { CheckpointRecord, CheckpointStore } from "../state/checkpoint-store.js";
import type { Job } from "./planner.js";
import {
  chooseBuildScript,
  fetchSonarMetrics,
  fileExists,
  parseAudit,
  parseOutdated,
  parseTestOutput,
  parseFailedTestNames,
  patientInstallCommand,
  patientTestCommand,
  readCommandTimeoutMinutes,
  runCommand,
  TRIAGE_JOB,
  type CommandOutcome,
  type CommandRunner,
  type FetchSonarOptions,
  type InstallResult,
  type TestCounts,
} from "./triage.js";
import { runGitCommand, type GitRunner } from "./surgeon.js";
import { canonicalTestName } from "./test-names.js";
import { checkCodegenPolicy, type CodegenPolicyInput, type PolicyResult } from "../policy/codegen-policy.js";
import {
  checkFlakyOnBase,
  loadFlakyTests,
  saveFlakyTests,
  shouldSkipBaseCheck,
} from "./flaky-tests.js";

/** The checkpoint namespace for verifier results. */
export const VERIFIER_AGENT = "verifier";

export interface VerificationBuildResult {
  command: string | null;
  exitCode: number | null;
  ok: boolean;
  note?: string;
}

export interface VerificationTestResult {
  command: string;
  exitCode: number | null;
  passed: number | null;
  failed: number | null;
  coverage: number | null;
}

/** The result of checking one job's own done condition. */
export interface DoneConditionResult {
  passed: boolean;
  reasons: string[];
  /** Non-failure remarks to surface with the verification result, e.g. a deferral note. */
  notes?: string[];
}

/** Facts about the checked-out branch that a done-condition checker may use. */
export interface DoneConditionContext {
  build: VerificationBuildResult;
  tests: VerificationTestResult;
  worktreePath: string;
  runner: CommandRunner;
  env: NodeJS.ProcessEnv;
  sonar?: FetchSonarOptions;
  gitRunner?: GitRunner;
  targetBranch?: string;
  /** Names of the tests that failed in this run, after retry and flaky check; undefined when the checker runs without them. */
  failedNames?: string[];
  /** Names of tests that failed in this run but were not in the baseline, after retry and flaky check. */
  newFailures?: string[];
  /** The passing count the latest baseline (tests-latest or triage tests) recorded, when known. */
  baselinePassed?: number | null;
  /** The line coverage percentage the latest baseline record carries, when known. */
  baselineCoverage?: number | null;
}

export type DoneConditionChecker = (
  job: Job,
  context: DoneConditionContext,
) => Promise<DoneConditionResult>;

export interface VerificationResult {
  jobId: string;
  commitSha: string;
  status: "passed" | "failed";
  passed: boolean;
  build: VerificationBuildResult;
  /** The dependency install that ran in the worktree before the build and tests. */
  install: InstallResult;
  tests: VerificationTestResult;
  coverage: number | null;
  /** Failing tests Triage recorded at the base commit; null when not measured. */
  baselineFailed?: number | null;
  /** Names of failing tests in the baseline (from triage checkpoint), capped at 500. */
  baselineFailedNames?: string[] | null;
  /** Names of tests that failed in this verification run, capped at 500. */
  failedNames?: string[] | null;
  /** Names of tests that failed in this run but were not in the baseline, capped at 500. */
  newFailures?: string[] | null;
  /** Whether a retry was performed due to new failing names on first run. */
  retried?: boolean;
  doneCondition: DoneConditionResult;
  reasons: string[];
  /** Non-failure remarks from the done condition (e.g. a deferred SonarQube check). */
  notes?: string[];
  policy: PolicyResult;
}

export interface VerifierOptions {
  job: Job;
  commitSha: string;
  /** Defaults to workspace/worktrees/<job-id>. */
  worktreePath?: string;
  /** Defaults to workspace. */
  workspaceDir?: string;
  runner?: CommandRunner;
  gitRunner?: GitRunner;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  env?: NodeJS.ProcessEnv;
  sonar?: FetchSonarOptions;
  doneConditionChecker?: DoneConditionChecker;
  /** Night-runner attempt (1 or 2), used to isolate this attempt's durable result. */
  attempt?: number;
  /** Directory where run artifacts (logs, state) are stored. */
  runsDir?: string;
  /** Night run id (e.g., night-2026-12-19), used to scope flaky test memory. */
  runId?: string;
  /** Target branch the job worktree was created from (for merge-base). */
  targetBranch?: string;
}

export interface LcovCoverage {
  linesFound: number;
  linesHit: number;
  percentage: number;
}

/**
 * Verifies the Surgeon's branch: the dependencies install first, then the
 * patient's build and coverage test run, then the job's own done condition.
 * Every process goes through the injected runner, which never uses a shell.
 */
export async function verifyJob(options: VerifierOptions): Promise<VerificationResult> {
  const { job, commitSha, logger, checkpoints } = options;
  const workspaceDir = options.workspaceDir ?? "workspace";
  const worktreePath = path.resolve(options.worktreePath ?? path.join(workspaceDir, "worktrees", job.id));
  const env = options.env ?? process.env;
  // The default runner carries this env's command time limit into every run.
  const runner = options.runner ?? ((file, args, cwd) => runCommand(file, args, cwd, env));

  const checkpointStep = options.attempt === undefined ? job.id : `${job.id}:attempt:${options.attempt}`;
  const previous = await findCheckpoint(checkpoints, VERIFIER_AGENT, checkpointStep);
  if (previous?.status === "done" && isVerificationResult(previous.detail)) {
    return previous.detail;
  }

  await checkpoints?.markStep(VERIFIER_AGENT, checkpointStep, "running", commitSha);

  // Run codegen policy check before build
  const gitRunner = options.gitRunner ?? runGitCommand;
  const policyResult = await runCodegenPolicyCheck(job, commitSha, worktreePath, env, gitRunner, logger, checkpoints, checkpointStep, options.targetBranch);
  const policyResults = policyResult.policyResults;
  if (!policyResult.passed) {
    return policyResult.result;
  }

  // Install the job worktree's dependencies before the build and the tests.
  // A resumed night reuses the install result recorded in its checkpoint
  // instead of reinstalling; a failed install is retried.
  const installStep = `${checkpointStep}:install`;
  const previousInstall = await findCheckpoint(checkpoints, VERIFIER_AGENT, installStep);
  let install: InstallResult;
  if (previousInstall?.status === "done" && isInstallResult(previousInstall.detail)) {
    install = previousInstall.detail;
  } else {
    const hasLockfile = await fileExists(path.join(worktreePath, "package-lock.json"));
    const installCommand = patientInstallCommand(env, hasLockfile);
    const installOutcome = await safeRun(runner, installCommand.file, installCommand.args, worktreePath);
    install = {
      command: installCommand.command,
      exitCode: installOutcome.exitCode,
      ok: installOutcome.exitCode === 0,
    };
    await checkpoints?.markStep(VERIFIER_AGENT, installStep, install.ok ? "done" : "failed", commitSha, install);
    if (!install.ok) {
      return installFailedResult(
        job,
        commitSha,
        install,
        installOutcome.stderr,
        policyResults,
        logger,
        checkpoints,
        checkpointStep,
      );
    }
  }

  const chosen = await chooseBuildScript(worktreePath);
  let build: VerificationBuildResult;
  let buildStderr = "";
  if (chosen.name === null) {
    // No build script: the build step is skipped, and a skipped build never rejects a job.
    build = { command: null, exitCode: null, ok: true, note: chosen.note };
  } else {
    const outcome = await safeRun(runner, "npm", ["run", chosen.name], worktreePath);
    buildStderr = outcome.stderr;
    build = {
      command: `npm run ${chosen.name}`,
      exitCode: outcome.exitCode,
      ok: outcome.exitCode === 0,
      ...(chosen.note === undefined ? {} : { note: chosen.note }),
    };
  }

  const testCommand = patientTestCommand(env);
  const baselineFailed = await readBaselineFailedTests(checkpoints);
  const baselineFailedNames = await readBaselineFailedNames(checkpoints);
  const baselineTotal = await readBaselineTestTotal(checkpoints);
  const baselinePassed = await readBaselinePassed(checkpoints);
  const baselineCoverage = await readBaselineCoverage(checkpoints);
  
  // A coverage job is judged by the lcov report its own test run leaves behind:
  // delete a stale report first, like the triage tests step does, so a previous
  // run's counts never decide the verdict. A removal that fails leaves the file
  // to the read, which decides.
  const isCoverageJob = COVERAGE_DONE_CONDITION.test(job.doneCondition.trim());
  if (isCoverageJob) {
    try {
      await fs.rm(path.join(worktreePath, "coverage", "lcov.info"), { force: true });
    } catch {
      // Nothing to do: the checker reads whatever remains.
    }
  }
  
  let testOutcome = await safeRun(runner, testCommand.file, testCommand.args, worktreePath);
  if (testOutcome.timedOut === true) {
    // The run never finished: its partial counts are not compared with the
    // baseline and a timeout is never a pass. Reject the attempt so the next
    // try or the second pass can deal with it and the night goes on.
    return await testRunTimedOutResult(
      job,
      commitSha,
      install,
      build,
      testCommand.command,
      readCommandTimeoutMinutes(env),
      policyResults,
      logger,
      checkpoints,
      checkpointStep,
      false,
    );
  }
  let counts = parseTestOutput(`${testOutcome.stdout}\n${testOutcome.stderr}`);
  let failedNames = parseFailedTestNames(`${testOutcome.stdout}\n${testOutcome.stderr}`);
  const coverage = await readLcovCoverage(path.join(worktreePath, "coverage", "lcov.info"));
  
  // The assertions one run executed (passed + failed): a runner that died
  // early reports fewer than the baseline recorded, which must never look
  // like a fix. A target-test job with no parsed counts fails outright.
  const firstRunAssertions = countAssertionsRun(counts);
  const tooFewAssertions = baselineTotal !== null && firstRunAssertions !== null && firstRunAssertions < baselineTotal;
  const isTargetTestsJob = TARGET_TESTS_DONE_CONDITION.test(job.doneCondition.trim());
  
  let retried = false;
  let retryAssertions: number | null = null;
  let newFailures: string[] = [];
  let newFailuresBeforeFlakyCheck = 0;
  let hadFlakyDrops = false;
  
  if (baselineFailedNames !== null) {
    // Count-based name comparison: a name is a new failure when it fails more times
    // now than in the baseline. Names are compared by their canonical form, so a
    // renamed assertion (tape 5) never reads as a new failure, and the same test
    // failing more often than before is still a new failure. On retry, keep for
    // each name the smaller count of the two runs before comparing.
    function countNames(arr: string[]): Map<string, number> {
      const m = new Map<string, number>();
      for (const n of arr) {
        const key = canonicalTestName(n);
        m.set(key, (m.get(key) ?? 0) + 1);
      }
      return m;
    }
    /** The real names behind one canonical name, in the order the run reported them. */
    function realNamesByCanonical(arr: string[]): Map<string, string[]> {
      const m = new Map<string, string[]>();
      for (const n of arr) {
        const key = canonicalTestName(n);
        const list = m.get(key);
        if (list === undefined) {
          m.set(key, [n]);
        } else if (!list.includes(n)) {
          list.push(n);
        }
      }
      return m;
    }
    /** The excess of each name over the baseline, listed by its real names. */
    function newFailureNames(counts: Map<string, number>, reals: Map<string, string[]>): string[] {
      const failures: string[] = [];
      for (const [name, count] of counts) {
        const baselineCount = baselineCounts.get(name) ?? 0;
        if (count > baselineCount) {
          const names = reals.get(name) ?? [name];
          for (let i = 0; i < count - baselineCount; i++) {
            failures.push(names[i] ?? names[names.length - 1]);
          }
        }
      }
      return failures;
    }
    const baselineCounts = countNames(baselineFailedNames);
    let currentCounts = countNames(failedNames);
    let currentReals = realNamesByCanonical(failedNames);
    
    newFailures = newFailureNames(currentCounts, currentReals);
    
    if ((newFailures.length > 0 || tooFewAssertions) && !retried) {
      // Retry once: run tests again and take the smaller count per name
      await logger?.log({
        agent: VERIFIER_AGENT,
        event: "verifier.tests.retry",
        job: job.id,
        detail: { firstRunFailed: failedNames.length, newFailures: newFailures.length },
      });
      
      const retryOutcome = await safeRun(runner, testCommand.file, testCommand.args, worktreePath);
      if (retryOutcome.timedOut === true) {
        // The retry hit the time limit too: reject the attempt, like the first run.
        return await testRunTimedOutResult(
          job,
          commitSha,
          install,
          build,
          testCommand.command,
          readCommandTimeoutMinutes(env),
          policyResults,
          logger,
          checkpoints,
          checkpointStep,
          true,
        );
      }
      const retryCounts = parseTestOutput(`${retryOutcome.stdout}\n${retryOutcome.stderr}`);
      retryAssertions = countAssertionsRun(retryCounts);
      const retryFailedNames = parseFailedTestNames(`${retryOutcome.stdout}\n${retryOutcome.stderr}`);
      const retryCountsMap = countNames(retryFailedNames);
      const retryReals = realNamesByCanonical(retryFailedNames);
      
      // For each name, keep the smaller count between first run and retry
      const mergedCounts = new Map<string, number>();
      for (const [name, count] of currentCounts) {
        const retryCount = retryCountsMap.get(name) ?? 0;
        mergedCounts.set(name, Math.min(count, retryCount));
      }
      // Also include names only in retry (shouldn't happen for flaky tests, but safe)
      for (const [name, count] of retryCountsMap) {
        if (!mergedCounts.has(name)) mergedCounts.set(name, count);
      }
      currentCounts = mergedCounts;
      
      // Merge the real names: first-run names first, retry names for the rest.
      const mergedReals = new Map<string, string[]>(currentReals);
      for (const [name, reals] of retryReals) {
        const list = mergedReals.get(name);
        if (list === undefined) {
          mergedReals.set(name, [...reals]);
        } else {
          for (const real of reals) {
            if (!list.includes(real)) list.push(real);
          }
        }
      }
      currentReals = mergedReals;
      
      // Rebuild failedNames from merged counts (sorted, with duplicates), by real names
      failedNames = [];
      for (const [name, count] of currentCounts) {
        const names = currentReals.get(name) ?? [name];
        for (let i = 0; i < count; i++) failedNames.push(names[i] ?? names[names.length - 1]);
      }
      failedNames.sort((a, b) => a.localeCompare(b));
      
      // Recompute newFailures after retry
      newFailures = newFailureNames(currentCounts, currentReals);
      
      // Use retry results for counts
      testOutcome = retryOutcome;
      counts = retryCounts;
      retried = true;
      
      await logger?.log({
        agent: VERIFIER_AGENT,
        event: "verifier.tests.retry",
        job: job.id,
        detail: { secondRunFailed: retryFailedNames.length, newFailures: newFailures.length },
      });
    }
  }
  
  if (tooFewAssertions && !retried) {
    // The baseline recorded no failing names to compare against, but the run
    // executed fewer assertions than the baseline: retry once and take the
    // larger total of the two runs. The missing assertions could have been a
    // crash that hides failing tests.
    await logger?.log({
      agent: VERIFIER_AGENT,
      event: "verifier.tests.retry",
      job: job.id,
      detail: { reason: "too_few_assertions", firstRunAssertions: firstRunAssertions ?? 0, baselineAssertions: baselineTotal ?? 0 },
    });
    const retryOutcome = await safeRun(runner, testCommand.file, testCommand.args, worktreePath);
    if (retryOutcome.timedOut === true) {
      // The retry hit the time limit too: reject the attempt, like the first run.
      return await testRunTimedOutResult(
        job,
        commitSha,
        install,
        build,
        testCommand.command,
        readCommandTimeoutMinutes(env),
        policyResults,
        logger,
        checkpoints,
        checkpointStep,
        true,
      );
    }
    counts = parseTestOutput(`${retryOutcome.stdout}\n${retryOutcome.stderr}`);
    retryAssertions = countAssertionsRun(counts);
    failedNames = parseFailedTestNames(`${retryOutcome.stdout}\n${retryOutcome.stderr}`);
    testOutcome = retryOutcome;
    retried = true;
  }
  
  // Save count before flaky check for the silent-pass guard
  newFailuresBeforeFlakyCheck = newFailures.length;
  
  // After retry, if there are still new failures, check them against the base commit
  // to identify flaky tests (tests that fail on the untouched base code).
  let checkedOnBase = false;
  if (newFailures.length > 0 && options.runsDir && options.runId && options.targetBranch) {
    // Load previously remembered flaky test names for this night
    const rememberedFlaky = await loadFlakyTests(options.runsDir, options.runId);
    
    // Filter out names already known to be flaky
    const namesToCheck = newFailures.filter((name) => !rememberedFlaky.has(name));
    
    // Skip base check if there are too many new failures (real breakage, not flakiness)
    const skipBaseCheck = shouldSkipBaseCheck(namesToCheck.length);
    
    if (namesToCheck.length > 0 && !skipBaseCheck) {
      // Check the remaining names on the base commit
      const flakyMap = await checkFlakyOnBase(
        worktreePath,
        testCommand,
        namesToCheck,
        runner,
        options.gitRunner ?? runGitCommand,
        env,
        options.targetBranch,
        2, // maxRuns = 2
      );
      
      // Collect names that failed on base (flaky)
      const newlyFlaky: string[] = [];
      for (const [name, isFlaky] of flakyMap) {
        if (isFlaky) {
          newlyFlaky.push(name);
        }
      }
      
      if (newlyFlaky.length > 0) {
        // Remember these flaky names for the rest of the night
        const updatedFlaky = new Set(rememberedFlaky);
        for (const name of newlyFlaky) {
          updatedFlaky.add(name);
        }
        await saveFlakyTests(options.runsDir, options.runId, updatedFlaky);
        
        // Remove flaky names from newFailures
        const flakySet = new Set(newlyFlaky);
        newFailures = newFailures.filter((name) => !flakySet.has(name));
        hadFlakyDrops = true;
        
        // Log the flaky tests that were dropped
        await logger?.log({
          agent: VERIFIER_AGENT,
          event: "verifier.flaky_tests",
          job: job.id,
          detail: { names: newlyFlaky, checkedOnBase: true },
        });
      }
      
      checkedOnBase = true;
    } else if (skipBaseCheck) {
      // Too many new failures - skip base check, keep today's verdict
      await logger?.log({
        agent: VERIFIER_AGENT,
        event: "verifier.flaky_tests",
        job: job.id,
        detail: { names: namesToCheck, checkedOnBase: false, skipped: true, reason: "too_many_new_failures" },
      });
    }
    
    // If all remaining new failures were already known flaky, log that too
    // Only clear newFailures if they were all known flaky (not just skipped)
    if (!checkedOnBase && !skipBaseCheck && namesToCheck.length === 0 && newFailures.length > 0) {
      await logger?.log({
        agent: VERIFIER_AGENT,
        event: "verifier.flaky_tests",
        job: job.id,
        detail: { names: newFailures, checkedOnBase: false },
      });
      // These were already known flaky, so drop them
      newFailures = [];
      hadFlakyDrops = true;
    }
  }
  
  const tests: VerificationTestResult = {
    command: testCommand.command,
    exitCode: testOutcome.exitCode,
    passed: counts?.passed ?? (testOutcome.exitCode === 0 ? 0 : null),
    failed: counts?.failed ?? (testOutcome.exitCode === 0 ? 0 : null),
    coverage: coverage?.percentage ?? null,
  };

  const context: DoneConditionContext = {
    build,
    tests,
    worktreePath,
    runner,
    env,
    ...(options.sonar === undefined ? {} : { sonar: options.sonar }),
    gitRunner: options.gitRunner ?? runGitCommand,
    targetBranch: options.targetBranch,
    failedNames,
    newFailures,
    baselinePassed,
    baselineCoverage,
  };
  const checker = options.doneConditionChecker ?? checkDoneCondition;
  const doneCondition = await checker(job, context);
  const reasons: string[] = [];
  if (!build.ok) {
    if (build.exitCode === null) {
      reasons.push(`${build.command} failed to start: ${buildStderr.trim() || "unknown error"}`);
    } else {
      reasons.push(`${build.command} exited with code ${build.exitCode}`);
    }
  }
  if (testOutcome.exitCode === null) {
    reasons.push(`${testCommand.command} could not run: ${testOutcome.stderr.trim() || "unknown error"}`);
  } else if (baselineFailedNames !== null) {
    // Name-based verdict: fail only if there are new failures not in baseline.
    // This applies even when baseline has zero failures (empty array) -- any failure
    // is new unless filtered out by the flaky test check.
    if (newFailures.length > 0) {
      const sample = newFailures.slice(0, 10).join(", ");
      reasons.push(`${testCommand.command} has ${newFailures.length} new failing test(s) not in baseline: ${sample}${newFailures.length > 10 ? " ..." : ""}`);
    } else if (
      testOutcome.exitCode !== 0 &&
      counts !== undefined &&
      counts.failed !== null &&
      failedNames.length === 0 &&
      counts.failed - (newFailuresBeforeFlakyCheck - newFailures.length) > (baselineFailed ?? 0)
    ) {
      // Silent-pass guard: tests failed and effective failures (total minus
      // flaky-check drops) exceed baseline, but parseFailedTestNames read no names.
      reasons.push(`${testCommand.command} failed ${counts.failed} tests but their names could not be read (baseline: ${baselineFailed ?? 0})`);
    } else if (testOutcome.exitCode !== 0 && counts === undefined && failedNames.length === 0 && !hadFlakyDrops) {
      // Silent-pass guard (no counts): tests failed but no test counts could be parsed
      // AND no failure names could be parsed either.
      // Only trigger if no flaky drops occurred (otherwise flaky check handled it).
      // Use existing reason for consistency with the count-based fallback path.
      reasons.push(`${testCommand.command} exited with code ${testOutcome.exitCode} and reported no test counts`);
    }
  } else if (counts === undefined && testOutcome.exitCode !== 0) {
    reasons.push(`${testCommand.command} exited with code ${testOutcome.exitCode} and reported no test counts`);
  } else if (tests.failed !== null && (baselineFailed === null ? tests.failed > 0 : tests.failed > baselineFailed)) {
    // Fallback to count-based when no baseline names were recorded (baselineFailedNames is null)
    reasons.push(
      baselineFailed === null
        ? `${testCommand.command} failed ${tests.failed} tests with no recorded baseline`
        : `${testCommand.command} failed ${tests.failed} tests (baseline: ${baselineFailed})`,
    );
  }
  // A crashed test process is never a fix: when fewer assertions ran than the
  // baseline recorded, the missing ones could have been any test. The larger
  // total of the run and its retry decides.
  let ranAssertions = firstRunAssertions;
  if (retryAssertions !== null && (ranAssertions === null || retryAssertions > ranAssertions)) {
    ranAssertions = retryAssertions;
  }
  if (baselineTotal !== null && ranAssertions !== null && ranAssertions < baselineTotal) {
    reasons.push(`only ${ranAssertions} of ${baselineTotal} baseline assertions ran, so the result cannot be trusted`);
  }
  // A target-test job with no parsed counts can never show its target tests
  // fixed: a crashed run leaves them out of the output and they read as done.
  if (isTargetTestsJob && counts === undefined) {
    reasons.push("the target tests cannot be compared: the test run reported no test counts");
  }
  // A passed done condition must not fail verification: only a failed one
  // contributes reasons. Its notes (e.g. a deferred SonarQube check) ride along.
  if (!doneCondition.passed) {
    reasons.push(...doneCondition.reasons);
  }
  const notes = doneCondition.notes ?? [];

  const passed = reasons.length === 0;
  const result: VerificationResult = {
    jobId: job.id,
    commitSha,
    status: passed ? "passed" : "failed",
    passed,
    build,
    install,
    tests,
    coverage: tests.coverage,
    baselineFailed,
    baselineFailedNames,
    failedNames: failedNames.length > 0 ? failedNames : null,
    newFailures: newFailures.length > 0 ? newFailures : null,
    retried,
    doneCondition,
    reasons,
    notes,
    policy: policyResults,
  };
  await logger?.log({ agent: VERIFIER_AGENT, event: "tests.result", job: job.id, detail: result });
  if (!passed) {
    await logger?.log({
      agent: VERIFIER_AGENT,
      event: "job.rejected",
      job: job.id,
      detail: { stage: "verification", reasons, baselineFailed, failed: tests.failed, newFailures },
    });
  }
  await checkpoints?.markStep(
    VERIFIER_AGENT,
    checkpointStep,
    passed ? "done" : "failed",
    commitSha,
    result,
  );
  return result;
}

/**
 * Rejects a job whose dependencies did not install in the worktree: the build
 * and the tests cannot run without them, so the install failure is the whole
 * verdict. The result is logged and checkpointed like any failed verification.
 */
async function installFailedResult(
  job: Job,
  commitSha: string,
  install: InstallResult,
  installStderr: string,
  policyResults: PolicyResult,
  logger: JsonlLogger | undefined,
  checkpoints: CheckpointStore | undefined,
  checkpointStep: string,
): Promise<VerificationResult> {
  const reason =
    install.exitCode === null
      ? `dependencies did not install: ${install.command} could not run: ${installStderr.trim() || "unknown error"}`
      : `dependencies did not install: ${install.command} exited with code ${install.exitCode}`;
  const result: VerificationResult = {
    jobId: job.id,
    commitSha,
    status: "failed",
    passed: false,
    build: { command: null, exitCode: null, ok: false, note: "skipped: dependencies did not install" },
    install,
    tests: { command: "", exitCode: null, passed: null, failed: null, coverage: null },
    coverage: null,
    doneCondition: { passed: false, reasons: [reason] },
    reasons: [reason],
    policy: policyResults,
  };
  await logger?.log({ agent: VERIFIER_AGENT, event: "tests.result", job: job.id, detail: result });
  await logger?.log({
    agent: VERIFIER_AGENT,
    event: "job.rejected",
    job: job.id,
    detail: { stage: "install", reasons: [reason] },
  });
  await checkpoints?.markStep(VERIFIER_AGENT, checkpointStep, "failed", commitSha, result);
  return result;
}

/**
 * Rejects a job whose patient test run (or its retry) hit the command time
 * limit: the run never finished, so its partial counts are not compared with
 * the baseline and a timeout is never a pass. The Surgeon's next try or the
 * second pass can deal with it and the night goes on. The result is logged and
 * checkpointed like any failed verification.
 */
async function testRunTimedOutResult(
  job: Job,
  commitSha: string,
  install: InstallResult,
  build: VerificationBuildResult,
  testCommand: string,
  timeoutMinutes: number,
  policyResults: PolicyResult,
  logger: JsonlLogger | undefined,
  checkpoints: CheckpointStore | undefined,
  checkpointStep: string,
  retried: boolean,
): Promise<VerificationResult> {
  const reason = `${testCommand} did not finish in ${timeoutMinutes} minutes`;
  const result: VerificationResult = {
    jobId: job.id,
    commitSha,
    status: "failed",
    passed: false,
    build,
    install,
    tests: { command: testCommand, exitCode: null, passed: null, failed: null, coverage: null },
    coverage: null,
    baselineFailed: null,
    baselineFailedNames: null,
    failedNames: null,
    newFailures: null,
    retried,
    doneCondition: { passed: false, reasons: [reason] },
    reasons: [reason],
    policy: policyResults,
  };
  await logger?.log({ agent: VERIFIER_AGENT, event: "tests.result", job: job.id, detail: result });
  await logger?.log({
    agent: VERIFIER_AGENT,
    event: "job.rejected",
    job: job.id,
    detail: { stage: "tests", reasons: [reason] },
  });
  await checkpoints?.markStep(VERIFIER_AGENT, checkpointStep, "failed", commitSha, result);
  return result;
}

/**
 * Runs the codegen policy check on the job's changes.
 * Returns the policy result and a failed verification result if any rule fails.
 */
async function runCodegenPolicyCheck(
  job: Job,
  commitSha: string,
  worktreePath: string,
  env: NodeJS.ProcessEnv,
  gitRunner: GitRunner,
  logger: JsonlLogger | undefined,
  checkpoints: CheckpointStore | undefined,
  checkpointStep: string,
  targetBranch?: string,
): Promise<{ passed: boolean; result: VerificationResult; policyResults: PolicyResult }> {
  // Determine the base commit: prefer merge-base with targetBranch, fall back to HEAD~1
  let baseRef = "HEAD~1";
  let usedFallback = false;
  let fallbackReason = "";
  if (targetBranch !== undefined) {
    const mergeBaseOutcome = await gitRunner(["merge-base", "HEAD", targetBranch], worktreePath);
    if (mergeBaseOutcome.exitCode === 0 && mergeBaseOutcome.stdout.trim() !== "") {
      baseRef = mergeBaseOutcome.stdout.trim();
    } else {
      usedFallback = true;
      fallbackReason = mergeBaseOutcome.exitCode !== 0 ? `merge-base exited ${mergeBaseOutcome.exitCode}: ${mergeBaseOutcome.stderr.trim()}` : "merge-base returned empty";
      await logger?.log({
        agent: VERIFIER_AGENT,
        event: "verifier.policy_base_fallback",
        job: job.id,
        detail: { reason: fallbackReason },
      });
    }
  }
  // Get the diff between the job branch and the base
  const diffOutcome = await gitRunner(["diff", baseRef, "HEAD"], worktreePath);
  if (diffOutcome.exitCode !== 0) {
    const emptyPolicy: PolicyResult = [
        { rule: "allowed-paths", ok: false, detail: "git diff failed" },
        { rule: "no-suppression", ok: false, detail: "git diff failed" },
        { rule: "no-exclusion", ok: false, detail: "git diff failed" },
        { rule: "no-skipped-tests", ok: false, detail: "git diff failed" },
        { rule: "no-secrets", ok: false, detail: "git diff failed" },
        { rule: "no-attribution", ok: false, detail: "git diff failed" },
        { rule: "diff-budget", ok: false, detail: "git diff failed" },
      ];
      return {
        passed: false,
        result: {
          jobId: job.id,
          commitSha,
          status: "failed",
          passed: false,
          build: { command: null, exitCode: null, ok: false, note: "git diff failed" },
          install: { command: "", exitCode: null, ok: false },
          tests: { command: "", exitCode: null, passed: null, failed: null, coverage: null },
          coverage: null,
          doneCondition: { passed: false, reasons: ["git diff failed"] },
          reasons: ["git diff failed"],
          policy: emptyPolicy,
        },
        policyResults: emptyPolicy,
      };
  }
  const diff = diffOutcome.stdout;

  // Get changed files with status
  const nameStatusOutcome = await gitRunner(["diff", "--name-status", baseRef, "HEAD"], worktreePath);
  const changedFiles = parseNameStatus(nameStatusOutcome.stdout);

  // Files tracked in the patient at the job's base commit; the policy judges changes against this list.
  const lsTreeOutcome = await gitRunner(["ls-tree", "-r", "--name-only", baseRef], worktreePath);
	  if (lsTreeOutcome.exitCode !== 0) {
	    return failedPolicyCheck(job, commitSha, "git ls-tree failed");
	  }
	  const baseTrackedFiles = lsTreeOutcome.stdout.split("\n").map((line) => line.trim()).filter((line) => line !== "");

  // Get test counts before and after (simplified: use current test run as after, before is unknown)
  // For now we'll use null for before since we don't have access to previous run
  const testCountsBefore = { passed: null, failed: null };
  const testCountsAfter = { passed: null, failed: null };

  // Get commit message
  const commitOutcome = await gitRunner(["log", "-1", "--pretty=%B"], worktreePath);
  const commitMessage = commitOutcome.stdout.trim();

  const policyInput: CodegenPolicyInput = {
    changedFiles,
    diff,
    commitMessage,
    baseTrackedFiles,
    env,
    testCountsBefore,
    testCountsAfter,
  };

  const policyResults = checkCodegenPolicy(policyInput);
  const failedRules = policyResults.filter((r) => !r.ok);

  // Record policy results in checkpoint
  await checkpoints?.markStep(VERIFIER_AGENT, `${checkpointStep}:policy`, "done", commitSha, policyResults);

  if (failedRules.length > 0) {
    const reasons = failedRules.map((r) => `policy:${r.rule}: ${r.detail}`);
    await logger?.log({
      agent: VERIFIER_AGENT,
      event: "job.rejected",
      job: job.id,
      detail: { stage: "policy", reasons },
    });
    return {
      passed: false,
      result: {
        jobId: job.id,
        commitSha,
        status: "failed",
        passed: false,
        build: { command: null, exitCode: null, ok: false, note: "policy check failed" },
        install: { command: "", exitCode: null, ok: false },
        tests: { command: "", exitCode: null, passed: null, failed: null, coverage: null },
        coverage: null,
        doneCondition: { passed: false, reasons },
        reasons,
        policy: policyResults,
      },
      policyResults,
    };
  }

  return { passed: true, result: null as any, policyResults };
}

/** Every policy rule, so one git failure can fail the whole check with a single reason. */
	const POLICY_RULE_NAMES = ["allowed-paths", "no-suppression", "no-exclusion", "no-skipped-tests", "no-secrets", "no-attribution", "diff-budget"];
	
	/** A verification result failing every policy rule because a git command could not run. */
	function failedPolicyCheck(
	  job: Job,
	  commitSha: string,
	  reason: string,
	): { passed: false; result: VerificationResult; policyResults: PolicyResult } {
	  const policyResults: PolicyResult = POLICY_RULE_NAMES.map((rule) => ({ rule, ok: false, detail: reason }));
	  return {
	    passed: false,
	    result: {
	      jobId: job.id,
	      commitSha,
	      status: "failed",
	      passed: false,
	      build: { command: null, exitCode: null, ok: false, note: reason },
	      install: { command: "", exitCode: null, ok: false },
	      tests: { command: "", exitCode: null, passed: null, failed: null, coverage: null },
	      coverage: null,
	      doneCondition: { passed: false, reasons: [reason] },
	      reasons: [reason],
	      policy: policyResults,
	    },
	    policyResults,
	  };
	}
	
	function parseNameStatus(output: string): { path: string; status: "added" | "modified" | "deleted" }[] {
  const lines = output.trim().split("\n").filter((line) => line.trim() !== "");
  return lines.map((line) => {
    const [status, ...pathParts] = line.split("\t");
    const path = pathParts.join("\t");
    switch (status) {
      case "A":
        return { path, status: "added" };
      case "M":
        return { path, status: "modified" };
      case "D":
        return { path, status: "deleted" };
      default:
        return { path, status: "modified" };
    }
  });
}

/**
 * The done-condition grammar of a target-test job, as the Planner emits it:
 * "the 3 failing tests in <file> pass and no other test starts failing"
 * (singular: "the 1 failing test in <file> passes ...").
 */
export const TARGET_TESTS_DONE_CONDITION = /^the (\d+) failing tests? in (\S+) pass(?:es)? and no other test starts failing$/;

	/**
	 * The done-condition grammar of a coverage job, as the Planner emits it:
	 * "new tests run at least 1 of the 12 untested lines in request.js from 74 to
	 * 308 and no other test starts failing" (one line: "...1 of the 1 untested
	 * line in lib/auth.js from 23 to 23...").
	 */
	export const COVERAGE_DONE_CONDITION = /^new tests run at least 1 of the (\d+) untested lines? in (\S+) from (\d+) to (\d+) and no other test starts failing$/;

	/** The rejection reason when a verification run has new failing tests. */
	function newFailuresReason(newFailures: readonly string[]): string {
	  const sample = newFailures.slice(0, 10).join(", ");
	  return `the verification run has ${newFailures.length} new failing test(s): ${sample}${newFailures.length > 10 ? " ..." : ""}`;
	}

	/**
	 * True when a repo-relative path is a test file: under a test/ or tests/
	 * directory, or named *.test.js or *.spec.js — the same definition the lcov
	 * gap parser uses, so a file the planner never gives a coverage target for is
	 * the only kind a coverage job may change.
	 */
	function isTestFilePath(filePath: string): boolean {
	  const segments = filePath.split(/[\\/]/);
	  const inTestDir = segments[0] === "test" || segments[0] === "tests";
	  const base = segments[segments.length - 1];
	  return inTestDir || base.endsWith(".test.js") || base.endsWith(".spec.js");
	}

	/**
	 * True when an lcov SF: path names the target file: it resolves, inside the
	 * worktree, to exactly that repo-relative path.
	 */
	function lcovSourceMatchesTarget(source: string, targetFile: string, worktreePath: string): boolean {
	  if (source === "") {
	    return false;
	  }
	  const root = path.resolve(worktreePath);
	  const resolved = path.isAbsolute(source) ? path.normalize(source) : path.resolve(root, source);
	  const relative = path.relative(root, resolved);
	  return relative !== "" && !relative.startsWith("..") && relative.split(/[\\/]/).join("/") === targetFile.split(/[\\/]/).join("/");
	}

	/**
	 * The hit count of every DA line an lcov report carries for the target file,
	 * merging records for one file by keeping the larger count per line.
	 */
	function targetLineHits(report: string, targetFile: string, worktreePath: string): Map<number, number> {
	  const hits = new Map<number, number>();
	  let inTargetFile = false;
	  for (const raw of report.split(/\r?\n/)) {
	    const line = raw.trim();
	    if (line.startsWith("SF:")) {
	      inTargetFile = lcovSourceMatchesTarget(line.slice(3).trim(), targetFile, worktreePath);
	    } else if (line.startsWith("DA:") && inTargetFile) {
	      const match = /^DA:(\d+),(\d+)/.exec(line);
	      if (match !== null) {
	        const lineNumber = Number(match[1]);
	        const count = Number(match[2]);
	        if (count > (hits.get(lineNumber) ?? 0)) {
	          hits.set(lineNumber, count);
	        }
	      }
	    } else if (line === "end_of_record") {
	      inTargetFile = false;
	    }
	  }
	  return hits;
	}

	/**
	 * Checks a coverage done condition: the job's target lines are counted in the
	 * fresh lcov report of the verification run. At least one line covered, more
	 * passing assertions than the baseline recorded and no new failures pass; the
	 * job's diff may only add or change test files, because library code would
	 * shift the line numbers the target names.
	 */
	async function checkCoverageDoneCondition(job: Job, context: DoneConditionContext): Promise<DoneConditionResult> {
	  const target = job.coverageTarget;
	  if (target === undefined || target.lines.length === 0) {
	    return failed("the job carries no coverage target for its done condition");
	  }
	  const newFailures = context.newFailures ?? [];
	  if (newFailures.length > 0) {
	    return failed(newFailuresReason(newFailures));
	  }
	  // The diff check: any changed file that is not a test file invalidates the
	 // target line numbers, so the job fails before the counts are read.
	  const gitRunner = context.gitRunner ?? runGitCommand;
	  const targetBranch = context.targetBranch ?? "origin/main";
	  const baseCommitOutcome = await gitRunner(["merge-base", "HEAD", targetBranch], context.worktreePath);
	  if (baseCommitOutcome.exitCode !== 0 || baseCommitOutcome.exitCode === null || !baseCommitOutcome.stdout.trim()) {
	    return failed(`could not determine base commit for ${targetBranch}`);
	  }
	  const baseCommit = baseCommitOutcome.stdout.trim();
	  const diffOutcome = await gitRunner(["diff", "--name-only", baseCommit, "--"], context.worktreePath);
	  if (diffOutcome.exitCode !== 0 || diffOutcome.exitCode === null) {
	    return failed(`git diff failed: ${diffOutcome.stderr.trim() || "unknown error"}`);
	  }
	  const changedFiles = diffOutcome.stdout.trim().split(/\r?\n/).filter((f) => f !== "");
	  for (const file of changedFiles) {
	    if (!isTestFilePath(file)) {
	      return failed(`a coverage job changed library code: ${file}`);
	    }
	  }
	  let report: string;
	  try {
	    report = await fs.readFile(path.join(context.worktreePath, "coverage", "lcov.info"), "utf8");
	  } catch {
	    return failed("the verification run reported no coverage report to count the target lines");
	  }
	  const hits = targetLineHits(report, target.file, context.worktreePath);
	  let covered = 0;
	  for (const line of target.lines) {
	    if ((hits.get(line) ?? 0) > 0) {
	      covered += 1;
	    }
	  }
	  if (covered === 0) {
	    return failed(`none of the ${target.lines.length} target lines are covered by the new tests`);
	  }
	  const baselinePassed = context.baselinePassed;
	  if (baselinePassed === undefined || baselinePassed === null) {
	    return failed("the baseline recorded no passing count to compare with the new tests");
	  }
	  const passed = context.tests.passed;
	  if (passed === null) {
	    return failed("the verification run reported no passing count to compare with the baseline");
	  }
	  if (passed <= baselinePassed) {
	    return failed(`the run reports ${passed} passing, which is not more than the baseline's ${baselinePassed} passing`);
	  }
	  const currentCoverage = parseLcovCoverage(report).percentage;
	  const note = `covered ${covered} of ${target.lines.length} target lines`;
	  const baselineCoverage = context.baselineCoverage;
	  return {
	    passed: true,
	    reasons: [],
	    notes:
	      baselineCoverage !== undefined && baselineCoverage !== null
	        ? [`${note}; coverage ${baselineCoverage}% to ${currentCoverage}%`]
	        : [note],
	  };
	}

/**
 * True when a done-condition note reports a target-test job that was only
 * partly fixed: "fixed 8 of 10 target tests; 2 still fail: ...".
 */
export function isPartialFixNote(note: string): boolean {
  return /^fixed \d+ of \d+ target tests/.test(note);
}

/**
 * Checks a target-test done condition: the job's targetTests are compared with
 * the failing names of the verification run by canonical name and count, so a
 * renamed assertion never reads as a new failure. The npm exit code does not
 * matter here: older failures keep it non-zero.
 */
function checkTargetTestsDoneCondition(job: Job, context: DoneConditionContext): DoneConditionResult {
  const targets = job.targetTests;
  if (targets === undefined || targets.length === 0) {
    return failed("the job carries no target tests for its done condition");
  }
  const failedNames = context.failedNames;
  if (failedNames === undefined) {
    return failed("the verification run reported no failing test names to compare with the target tests");
  }
  const newFailures = context.newFailures ?? [];
  if (newFailures.length > 0) {
    return failed(newFailuresReason(newFailures));
  }
  const failingCounts = new Map<string, number>();
  for (const name of failedNames) {
    const key = canonicalTestName(name);
    failingCounts.set(key, (failingCounts.get(key) ?? 0) + 1);
  }
  // Count comparison: a name that is in targetTests twice and fails once is
  // one fixed and one left. Each failing instance matches one target instance.
  const stillFailing: string[] = [];
  for (const target of targets) {
    const key = canonicalTestName(target);
    const left = failingCounts.get(key) ?? 0;
    if (left > 0) {
      stillFailing.push(target);
      failingCounts.set(key, left - 1);
    }
  }
  if (stillFailing.length === 0) {
    return passedCondition();
  }
  if (stillFailing.length === targets.length) {
    return failed(`none of the ${targets.length} target tests were fixed`);
  }
  const fixed = targets.length - stillFailing.length;
  return {
    passed: true,
    reasons: [],
    notes: [`fixed ${fixed} of ${targets.length} target tests; ${stillFailing.length} still fail: ${stillFailing.join(", ")}`],
  };
}

/**
 * Checks the concrete done conditions emitted by the Planner. Text that has no
 * deterministic checker is rejected rather than treated as satisfied.
 */
export async function checkDoneCondition(
  job: Job,
  context: DoneConditionContext,
): Promise<DoneConditionResult> {
  const condition = job.doneCondition.trim();
  const testCounts = /^npm test exits 0 and reports (\d+) passing and (\d+) failing$/.exec(condition);
  if (testCounts !== null) {
    const expectedPassed = Number(testCounts[1]);
    const expectedFailed = Number(testCounts[2]);
    if (context.tests.exitCode !== 0) {
      return failed(`npm test exited with code ${context.tests.exitCode}`);
    }
    if (context.tests.passed !== expectedPassed || context.tests.failed !== expectedFailed) {
      return failed(
        `npm test reported ${context.tests.passed ?? "unknown"} passing and ${context.tests.failed ?? "unknown"} failing; expected ${expectedPassed} passing and ${expectedFailed} failing`,
      );
    }
    return passedCondition();
  }

  const audit = /^npm audit reports no advisories for (\S+)$/.exec(condition);
  if (audit !== null) {
    const outcome = await safeRun(context.runner, "npm", ["audit", "--json"], context.worktreePath);
    if (outcome.exitCode === null) {
      return failed(`npm audit failed to start: ${outcome.stderr.trim() || "unknown error"}`);
    }
    const result = parseAudit(`${outcome.stdout}\n${outcome.stderr}`);
    return result.packages.includes(audit[1])
      ? failed(`npm audit still reports an advisory for ${audit[1]}`)
      : passedCondition();
  }

  const auditCriticalHigh = /^npm audit reports no critical or high advisory for (.+)$/.exec(condition);
  if (auditCriticalHigh !== null) {
    const outcome = await safeRun(context.runner, "npm", ["audit", "--json"], context.worktreePath);
    if (outcome.exitCode === null) {
      return failed(`npm audit failed to start: ${outcome.stderr.trim() || "unknown error"}`);
    }
    const result = parseAudit(`${outcome.stdout}\n${outcome.stderr}`);
    // Parse package names: split on commas and on the word "and" (with or
    // without a comma before it), trim, drop empties. npm package names never
    // contain whitespace, so a standalone "and" is always a separator.
    const packageNames = splitPackageNames(auditCriticalHigh[1]);
    const failingPackages: string[] = [];
    for (const name of packageNames) {
      const detail = result.details?.[name];
      if (detail && (detail.severity === "critical" || detail.severity === "high")) {
        failingPackages.push(name);
      }
    }
    if (failingPackages.length > 0) {
      return failed(`npm audit still reports a critical or high advisory for ${failingPackages.join(", ")}`);
    }
    return passedCondition();
  }

  const outdated = /^npm outdated no longer lists (\S+)$/.exec(condition);
  if (outdated !== null) {
    const outcome = await safeRun(context.runner, "npm", ["outdated", "--json"], context.worktreePath);
    if (outcome.exitCode === null) {
      return failed(`npm outdated failed to start: ${outcome.stderr.trim() || "unknown error"}`);
    }
    const result = parseOutdated(`${outcome.stdout}\n${outcome.stderr}`);
    return result.names.includes(outdated[1])
      ? failed(`npm outdated still lists ${outdated[1]}`)
      : passedCondition();
  }

  const sonarMetric = /^SonarQube reports 0 (.+) for the patient project$/.exec(condition);
  if (sonarMetric !== null) {
    const metrics = await fetchSonarMetrics(context.env, context.sonar ?? {});
    if (metrics.status !== "ok") {
      return failed(metrics.status === "error" ? metrics.error : "SonarQube configuration is incomplete");
    }
    const key = sonarMetricKey(sonarMetric[1]);
    const value = key === null ? null : metrics.metrics[key];
    if (value === null) {
      return failed(`SonarQube did not report ${sonarMetric[1]}`);
    }
    return value === 0
      ? passedCondition()
      : failed(`SonarQube reports ${value} ${sonarMetric[1]}`);
  }

  const targetTestsCondition = TARGET_TESTS_DONE_CONDITION.exec(condition);
  if (targetTestsCondition !== null) {
    return checkTargetTestsDoneCondition(job, context);
  }

  if (COVERAGE_DONE_CONDITION.test(condition)) {
    return await checkCoverageDoneCondition(job, context);
  }

  const sonarFileIssues = /^SonarQube reports none of these issues in (\S+)$/.exec(condition);
  if (sonarFileIssues !== null) {
    const filePath = sonarFileIssues[1];
    const gitRunner = context.gitRunner ?? runGitCommand;
    const targetBranch = context.targetBranch ?? "origin/main";
    // Get the base commit using merge-base with the target branch
    const baseCommitOutcome = await gitRunner(["merge-base", "HEAD", targetBranch], context.worktreePath);
    if (baseCommitOutcome.exitCode !== 0 || baseCommitOutcome.exitCode === null || !baseCommitOutcome.stdout.trim()) {
      return failed(`could not determine base commit for ${targetBranch}`);
    }
    const baseCommit = baseCommitOutcome.stdout.trim();
    // Get the list of changed files between the base commit and HEAD
    const diffOutcome = await gitRunner(["diff", "--name-only", baseCommit, "--"], context.worktreePath);
    if (diffOutcome.exitCode !== 0 || diffOutcome.exitCode === null) {
      return failed(`git diff failed: ${diffOutcome.stderr.trim() || "unknown error"}`);
    }
    const changedFiles = diffOutcome.stdout.trim().split(/\r?\n/).filter((f) => f !== "");
    const fileChanged = changedFiles.some((f) => f === filePath || f.endsWith(`/${filePath}`));
    if (!fileChanged) {
      return failed(`the job did not change ${filePath}`);
    }
    // The file was changed - defer final check to the gate
    return { passed: true, reasons: [], notes: ["file changed; final SonarQube check deferred to gate"] };
  }

  if (condition === "npm test exits 0") {
    return context.tests.exitCode === 0
      ? passedCondition()
      : failed(`npm test exited with code ${context.tests.exitCode}`);
  }

  if (condition === "npm ci exits 0") {
    const outcome = await safeRun(context.runner, "npm", ["ci"], context.worktreePath);
    return outcome.exitCode === 0
      ? passedCondition()
      : failed(`npm ci exited with code ${outcome.exitCode}`);
  }

  const command = /^(.+?) exits 0$/.exec(condition);
  if (command !== null) {
    const name = command[1].trim();
    if (name === context.build.command) {
      return context.build.ok ? passedCondition() : failed(`${name} did not exit 0`);
    }
    if (name.startsWith("npm run ")) {
      const script = name.slice("npm run ".length).trim();
      const outcome = await safeRun(context.runner, "npm", ["run", script], context.worktreePath);
      return outcome.exitCode === 0 ? passedCondition() : failed(`${name} exited with code ${outcome.exitCode}`);
    }
  }

  return failed(`no deterministic checker for done condition: ${condition}`);
}

/** Parses the line and branch coverage totals from an LCOV report. */
export function parseLcovCoverage(report: string): LcovCoverage {
  const linesFound = sumLcovValues(report, "LF");
  const linesHit = sumLcovValues(report, "LH");
  const percentage = linesFound === 0 ? 0 : Math.round((linesHit / linesFound) * 10000) / 100;
  return { linesFound, linesHit, percentage };
}

async function readLcovCoverage(reportPath: string): Promise<LcovCoverage | null> {
  try {
    return parseLcovCoverage(await fs.readFile(reportPath, "utf8"));
  } catch {
    return null;
  }
}

function sumLcovValues(report: string, key: "LF" | "LH"): number {
  let total = 0;
  for (const match of report.matchAll(new RegExp(`^${key}:(\\d+)$`, "gm"))) {
    total += Number(match[1]);
  }
  return total;
}

/**
 * The baseline record every comparison uses: the "tests-latest" step when the
 * night recorded one (a merge changed the passing count), else the triage
 * "tests" step. undefined when neither exists or neither finished.
 */
async function readBaselineRecord(checkpoints: CheckpointStore | undefined): Promise<CheckpointRecord | undefined> {
  if (checkpoints === undefined) {
    return undefined;
  }
  const records = await checkpoints.load();
  return (
    records.find((entry) => entry.jobId === TRIAGE_JOB && entry.step === "tests-latest" && entry.status === "done") ??
    records.find((entry) => entry.jobId === TRIAGE_JOB && entry.step === "tests" && entry.status === "done")
  );
}

/**
 * The failing test count the latest baseline recorded. null when no baseline
 * record exists or it carries no count.
 */
async function readBaselineFailedTests(
  checkpoints: CheckpointStore | undefined,
): Promise<number | null> {
  const record = await readBaselineRecord(checkpoints);
  const failed = (record?.detail as { failed?: unknown } | undefined)?.failed;
  return typeof failed === "number" && Number.isFinite(failed) ? failed : null;
}

/**
 * The failing test names Triage recorded at the base (the triage "tests"
 * checkpoint detail). null when triage never ran, did not finish, or could
 * not parse names. Returns a sorted, de-duplicated list capped at 500.
 */
async function readBaselineFailedNames(
  checkpoints: CheckpointStore | undefined,
): Promise<string[] | null> {
  const record = await readBaselineRecord(checkpoints);
  const failedNames = (record?.detail as { failedNames?: unknown } | undefined)?.failedNames;
  if (!Array.isArray(failedNames)) {
    return null;
  }
  return failedNames.filter((n): n is string => typeof n === "string").sort((a, b) => a.localeCompare(b));
}

/**
 * The total assertions Triage recorded at the base (the passed plus failed
 * counts of the triage "tests" checkpoint). null when triage never ran, did
 * not finish, or either count is not a finite number.
 */
async function readBaselineTestTotal(
  checkpoints: CheckpointStore | undefined,
): Promise<number | null> {
  const record = await readBaselineRecord(checkpoints);
  const detail = record?.detail as { passed?: unknown; failed?: unknown } | undefined;
  const passed = detail?.passed;
  const failed = detail?.failed;
  if (
    typeof passed !== "number" ||
    typeof failed !== "number" ||
    !Number.isFinite(passed) ||
    !Number.isFinite(failed)
  ) {
    return null;
  }
  return passed + failed;
}

/**
 * The passing count the latest baseline recorded, null when no baseline record
 * exists or it carries no count. The coverage check compares with it.
 */
async function readBaselinePassed(checkpoints: CheckpointStore | undefined): Promise<number | null> {
  const record = await readBaselineRecord(checkpoints);
  const passed = (record?.detail as { passed?: unknown } | undefined)?.passed;
  return typeof passed === "number" && Number.isFinite(passed) ? passed : null;
}

/**
 * The line coverage percentage the latest baseline record carries (only a
 * "tests-latest" record does), null when unknown.
 */
async function readBaselineCoverage(checkpoints: CheckpointStore | undefined): Promise<number | null> {
  const record = await readBaselineRecord(checkpoints);
  const coverage = (record?.detail as { coverage?: unknown } | undefined)?.coverage;
  return typeof coverage === "number" && Number.isFinite(coverage) ? coverage : null;
}

/**
 * The assertions one test run executed (passed + failed). null when no counts
 * were parsed or either count is missing, so a crashed run reads as unknown,
 * never as zero.
 */
function countAssertionsRun(counts: TestCounts | undefined): number | null {
  if (counts === undefined || counts.passed === null || counts.failed === null) {
    return null;
  }
  return counts.passed + counts.failed;
}

async function safeRun(
  runner: CommandRunner,
  file: string,
  args: readonly string[],
  cwd: string,
): Promise<CommandOutcome> {
  try {
    return await runner(file, args, cwd);
  } catch (error) {
    return { exitCode: null, stdout: "", stderr: describe(error) };
  }
}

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

function isInstallResult(value: unknown): value is InstallResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { command?: unknown }).command === "string" &&
    typeof (value as { ok?: unknown }).ok === "boolean"
  );
}

function isVerificationResult(value: unknown): value is VerificationResult {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { status?: unknown }).status === "passed" &&
    typeof (value as { jobId?: unknown }).jobId === "string"
  );
}

function passedCondition(): DoneConditionResult {
  return { passed: true, reasons: [] };
}

function failed(reason: string): DoneConditionResult {
  return { passed: false, reasons: [reason] };
}

/** True when ch is a word character, the class \b uses for boundaries. */
function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /\w/.test(ch);
}

/**
 * Splits the package list of an "npm audit reports no critical or high
 * advisory for ..." condition into the names it carries: commas and the word
 * "and" separate names, each name is trimmed and empty parts are dropped.
 * Plain string code: the regex it replaces (`,|\s+and\b|\band\s+`) was
 * flagged by SonarQube S8786 for super-linear backtracking, and this scan
 * gives the same names for the same text. A name is never cut in two: "and"
 * separates only on word boundaries, so names such as "android-x" or
 * "command-line-args" stay whole.
 */
export function splitPackageNames(text: string): string[] {
  const names: string[] = [];
  let start = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === ",") {
      names.push(text.slice(start, i));
      i += 1;
      start = i;
    } else if (/\s/.test(ch)) {
      let end = i;
      while (end < text.length && /\s/.test(text[end])) {
        end += 1;
      }
      if (text.startsWith("and", end) && !isWordChar(text[end + 3])) {
        names.push(text.slice(start, i));
        i = end + 3;
        start = i;
      } else {
        i = end;
      }
    } else if (
      text.startsWith("and", i) &&
      (i === 0 || !isWordChar(text[i - 1])) &&
      /\s/.test(text[i + 3] ?? "")
    ) {
      names.push(text.slice(start, i));
      i += 3;
      start = i;
    } else {
      i += 1;
    }
  }
  names.push(text.slice(start));
  return names.map((name) => name.trim()).filter((name) => name !== "");
}

function sonarMetricKey(label: string): "bugs" | "vulnerabilities" | "codeSmells" | "securityHotspots" | null {
  switch (label.trim()) {
    case "bugs":
      return "bugs";
    case "vulnerabilities":
      return "vulnerabilities";
    case "code smells":
      return "codeSmells";
    case "security hotspots":
      return "securityHotspots";
    default:
      return null;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
