import { promises as fs } from "node:fs";
import path from "node:path";
import { parseFailedTestNames, patientInstallCommand } from "./triage.js";
import type { GitRunner, GitOutcome } from "./surgeon.js";

/**
 * File name for the night's flaky test names, stored under the runs state directory
 * and scoped by the night's run id.
 */
const FLAKY_TESTS_FILE_NAME = "verifier-flaky-tests.json";

/**
 * Maximum number of new failures after which we skip the base commit check.
 * More than this many new failures indicates a real breakage, not flakiness.
 */
const MAX_NEW_FAILURES_FOR_BASE_CHECK = 5;

export interface FlakyTestsRecord {
  runId: string | null;
  names: string[];
}

/**
 * Loads the set of test names already known to be flaky for this night.
 * Returns an empty set if the file is missing, unreadable, or belongs to a different run id.
 */
export async function loadFlakyTests(
  runsDir: string,
  runId: string | undefined,
): Promise<Set<string>> {
  const filePath = path.join(runsDir, "state", FLAKY_TESTS_FILE_NAME);
  try {
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) {
      return new Set();
    }
    const record = parsed as FlakyTestsRecord;
    const storedRunId = typeof record.runId === "string" ? record.runId : null;
    if (storedRunId !== (runId ?? null) || !Array.isArray(record.names)) {
      return new Set();
    }
    return new Set(record.names.filter((n): n is string => typeof n === "string" && n !== ""));
  } catch {
    // A missing or unreadable file simply means no flaky tests have been recorded yet.
    return new Set();
  }
}

/**
 * Saves the set of flaky test names for this night.
 */
export async function saveFlakyTests(
  runsDir: string,
  runId: string | undefined,
  names: ReadonlySet<string>,
): Promise<void> {
  const filePath = path.join(runsDir, "state", FLAKY_TESTS_FILE_NAME);
  const record: FlakyTestsRecord = { runId: runId ?? null, names: [...names] };
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(record)}\n`, "utf8");
}

/**
 * Runs the patient's test command on the base commit in a temporary git worktree
 * to check if any of the given test names are flaky (fail on the base commit).
 * 
 * @param worktreePath - The current job's worktree path
 * @param testCommand - The test command to run
 * @param names - The test names to check for flakiness
 * @param runner - Command runner
 * @param gitRunner - Git command runner
 * @param env - Environment variables
 * @param targetBranch - The target branch the job worktree was created from (for merge-base)
 * @param maxRuns - Maximum number of runs on the base commit (default 2)
 * @returns Map of test name -> whether it failed on base at least once (true = flaky)
 */
export async function checkFlakyOnBase(
  worktreePath: string,
  testCommand: { file: string; args: readonly string[]; command: string },
  names: string[],
  runner: (file: string, args: readonly string[], cwd: string) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>,
  gitRunner: GitRunner,
  env: NodeJS.ProcessEnv,
  targetBranch: string,
  maxRuns: number = 2,
): Promise<Map<string, boolean>> {
  // Create temporary worktree next to the job worktree
  const baseWorktreePath = path.join(path.dirname(worktreePath), `.base-flaky-check-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  
  const flakyMap = new Map<string, boolean>();
  for (const name of names) {
    flakyMap.set(name, false);
  }
  
  let worktreeCreated = false;
  try {
    // Get the base commit using merge-base with the target branch
    // Run from the job worktree itself
    const baseCommitOutcome = await gitRunner(["merge-base", "HEAD", targetBranch], worktreePath);
    if (baseCommitOutcome.exitCode !== 0 || baseCommitOutcome.exitCode === null) {
      // Cannot determine base commit (null = command failed to start), return all false (not flaky)
      return flakyMap;
    }
    const baseCommit = baseCommitOutcome.stdout.trim();
    if (!baseCommit) {
      // Empty output, cannot determine base commit
      return flakyMap;
    }
    
    // Create a temporary worktree at the base commit
    // Run from the job worktree itself
    await fs.mkdir(path.dirname(baseWorktreePath), { recursive: true });
    const addOutcome = await gitRunner(["worktree", "add", "--detach", baseWorktreePath, baseCommit], worktreePath);
    if (addOutcome.exitCode !== 0 || addOutcome.exitCode === null) {
      // Cannot create base worktree, return all false
      return flakyMap;
    }
    worktreeCreated = true;
    
    // Check if package-lock.json exists in the base worktree
    const hasLockfile = await fileExists(path.join(baseWorktreePath, "package-lock.json"));
    
    // Install dependencies in the base worktree
    const installCommand = patientInstallCommand(env, hasLockfile);
    const installOutcome = await runner(installCommand.file, installCommand.args, baseWorktreePath);
    if (installOutcome.exitCode !== 0 || installOutcome.exitCode === null) {
      // Install failed on base (or failed to start), cannot run tests - return all false
      return flakyMap;
    }
    
    // Run tests up to maxRuns times on the base commit
    for (let run = 0; run < maxRuns; run++) {
      const testOutcome = await runner(testCommand.file, testCommand.args, baseWorktreePath);
      // Treat null exitCode as test failure (command failed to start)
      if (testOutcome.exitCode !== 0 || testOutcome.exitCode === null) {
        const failedNames = parseFailedTestNames(`${testOutcome.stdout}\n${testOutcome.stderr}`);
        
        // Mark any names that failed in this run as flaky
        for (const name of failedNames) {
          if (flakyMap.has(name)) {
            flakyMap.set(name, true);
          }
        }
      }
      
      // Early exit: if all names have failed at least once, stop
      if (Array.from(flakyMap.values()).every((v) => v === true)) {
        break;
      }
    }
    
    return flakyMap;
  } finally {
    // Clean up the temporary worktree
    if (worktreeCreated) {
      try {
        await gitRunner(["worktree", "remove", "--force", baseWorktreePath], worktreePath);
      } catch {
        // Ignore cleanup errors
      }
      try {
        await fs.rm(baseWorktreePath, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
    }
  }
}

/**
 * Helper to check if a file exists
 */
async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks if the base commit check should be skipped based on the number of new failures.
 * Returns true if there are more than MAX_NEW_FAILURES_FOR_BASE_CHECK new failures,
 * indicating a real breakage rather than flakiness.
 */
export function shouldSkipBaseCheck(newFailureCount: number): boolean {
  return newFailureCount > MAX_NEW_FAILURES_FOR_BASE_CHECK;
}