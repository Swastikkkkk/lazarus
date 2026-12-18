Raise coverage of src/night.ts (about 93% of lines, 79% of branches) and the rest of src/agents/surgeon.ts (about 90%) with tests only. Touch only test/night.test.ts and test/agents/surgeon.test.ts. Do not change any file under src/. Do not skip, disable or loosen any existing test. No network, no real git remote and no real Tirion: use the injected git runner, command runner, steps, checkpoints and temp directories the suites already use.

Read both source files first and match the real names. Add small tests, each named after the behaviour it checks.

night.ts:
1. ensurePatientCheckout: when workspace/target does not exist it runs git clone with the configured URL; when it exists as a directory it fetches the configured branch; when it exists as a file it throws "Patient checkout is not a directory"; a failed clone or fetch throws "<command> failed with code N: <stderr>".
2. The already-done precheck: when the done-condition check throws, a job.precheck.error event is logged and the job still runs.
3. A checkpoint that already holds an attempt beyond two marks the job needs_human without another retry.
4. A job skipped because of its stored state counts in jobsSkipped in the summary.
5. readBudget through runNight's env: NIGHT_MAX_JOBS set to a negative number or a non-integer throws "must be a non-negative integer"; NIGHT_MAX_HOURS set to a negative number or text throws "must be a non-negative number"; blank values use the defaults.

surgeon.ts:
6. Session reuse when the stored session has no answerPath in its metadata: the answer path comes from the stored args' -o flag, and when neither is present it falls back to the default answer path.
7. A stored session for a different run id or attempt is not reused.
8. prepareWorktree when git show-ref fails, and commitChanges when git rev-parse returns an empty sha, throw with the messages the code uses.
9. tirionFailure's fallback: a Tirion step that exits 0 but is not ok gives "Tirion did not succeed" or the given fallback.

Run the two test files first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass with no skipped tests, and both files' line coverage must go up.
