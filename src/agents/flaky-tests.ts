import { promises as fs } from "node:fs";
import path from "node:path";
import { parseFailedTestNames, patientInstallCommand } from "./triage.js";

/**
 * File name for the night's flaky test names, stored under the runs state directory
 * and scoped by the night's run id.
 */
const FLAKY_TESTS_FILE_NAME = "verifier-flaky-tests.json";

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
 * @param worktreePath - The current job's worktree path (to find the patient repo)
 * @param testCommand - The test command to run
 * @param names - The test names to check for flakiness
 * @param runner - Command runner
 * @param gitRunner - Git command runner
 * @param env - Environment variables
 * @param maxRuns - Maximum number of runs on the base commit (default 2)
 * @returns Map of test name -> whether it failed on base at least once (true = flaky)
 */
export async function checkFlakyOnBase(
  worktreePath: string,
  testCommand: { file: string; args: readonly string[]; command: string },
  names: string[],
  runner: (file: string, args: readonly string[], cwd: string) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>,
  gitRunner: (args: readonly string[], cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>,
  env: NodeJS.ProcessEnv,
  maxRuns: number = 2,
): Promise<Map<string, boolean>> {
  const patientPath = path.resolve(worktreePath, "..");
  const baseWorktreePath = path.join(path.dirname(worktreePath), `.base-flaky-check-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  
  const flakyMap = new Map<string, boolean>();
  for (const name of names) {
    flakyMap.set(name, false);
  }
  
  let worktreeCreated = false;
  try {
    // Get the base commit (the commit the job branched from)
    // The worktree is at the job branch, so HEAD~1 should be the base commit
    const baseCommitOutcome = await gitRunner(["rev-parse", "HEAD~1"], worktreePath);
    if (baseCommitOutcome.exitCode !== 0) {
      // Cannot determine base commit, return all false (not flaky)
      return flakyMap;
    }
    const baseCommit = baseCommitOutcome.stdout.trim();
    
    // Create a temporary worktree at the base commit
    await fs.mkdir(path.dirname(baseWorktreePath), { recursive: true });
    const addOutcome = await gitRunner(["worktree", "add", "--detach", baseWorktreePath, baseCommit], patientPath);
    if (addOutcome.exitCode !== 0) {
      // Cannot create base worktree, return all false
      return flakyMap;
    }
    worktreeCreated = true;
    
    // Check if package-lock.json exists in the base worktree
    const hasLockfile = await fileExists(path.join(baseWorktreePath, "package-lock.json"));
    
    // Install dependencies in the base worktree
    const installCommand = patientInstallCommand(env, hasLockfile);
    const installOutcome = await runner(installCommand.file, installCommand.args, baseWorktreePath);
    if (installOutcome.exitCode !== 0) {
      // Install failed on base, cannot run tests - return all false
      return flakyMap;
    }
    
    // Run tests up to maxRuns times on the base commit
    for (let run = 0; run < maxRuns; run++) {
      const testOutcome = await runner(testCommand.file, testCommand.args, baseWorktreePath);
      const failedNames = parseFailedTestNames(`${testOutcome.stdout}\n${testOutcome.stderr}`);
      
      // Mark any names that failed in this run as flaky
      for (const name of failedNames) {
        if (flakyMap.has(name)) {
          flakyMap.set(name, true);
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
        await gitRunner(["worktree", "remove", "--force", baseWorktreePath], patientPath);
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