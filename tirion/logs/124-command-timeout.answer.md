Done. Everything passes; per the standing rules I made no commit (the workflow commits) — the four changed paths are left in the working tree by design.

**What changed**

- `src/agents/triage.ts`
  - `runCommand` now spawns each command detached (its own process group) and enforces a time limit from `LAZARUS_COMMAND_TIMEOUT_MINUTES` (default 15, read via the new exported `readCommandTimeoutMinutes`, which throws `LAZARUS_COMMAND_TIMEOUT_MINUTES must be a positive integer` on invalid values). When the limit passes it SIGTERMs the whole group, then SIGKILLs it 10 s later (`COMMAND_TIMEOUT_KILL_GRACE_MS`) if anything is still alive, so test servers and grandchildren die too. A timed-out command resolves with `exitCode: null`, the output collected so far, stderr ending in `timed out after N minutes`, and `timedOut: true` (new optional field on `CommandOutcome`; absent otherwise, so existing outcomes are byte-identical). Non-timeout behavior is preserved (non-zero exits, ENOENT → `exitCode: null`, signal-kills → `exitCode: null` with the old `Command failed:` message); output is capped like the old 32 MB `maxBuffer`.
- `src/agents/verifier.ts`
  - When the patient test run — or its retry — comes back `timedOut`, `verifyJob` rejects the attempt immediately via a new `testRunTimedOutResult` with reason `"<test command> did not finish in N minutes"` (N from the same reader). Partial counts are never parsed, compared with the baseline, or treated as a pass; no retry/flaky-check/done-condition runs after it; the result is logged (`tests.result`, `job.rejected` stage `tests`) and checkpointed as `failed`, so the night moves on and the next attempt re-verifies. The default runner now carries `verifyJob`'s env into the time limit.
- Tests (`test/agents/triage.test.ts`, `test/agents/verifier.test.ts`): reader default/valid/invalid values; a command finishing in time unchanged; a past-limit command killed with `timedOut: true`, the output so far and the `timed out after` line; SIGKILL after the 10 s grace when SIGTERM is ignored; the group kill proven by a spawned grandchild's heartbeat stopping; signal-kill and buffer-cap cases; Verifier rejects a timed-out run (first run and retry), never merges it, and skips baseline comparison. Real subprocesses with fake timers; children signal readiness in real time before the clock advances (an earlier version raced child startup — fixed and re-run).

**Verification**

- `npx tsc --noEmit`: clean.
- Changed tests first, then the whole suite with coverage: **1196 tests passed, 0 skipped, 28/28 files, exit 0**.
- Coverage of touched files: `src/agents/triage.ts` 97.87% lines, `src/agents/verifier.ts` 98.84% lines (thresholds: 80% overall — no drop).

Nothing remains and nothing fails. One note: the vitest GitHub reporter prints an `EROFS` error trying to write a step-summary file to a read-only runner path; it is environmental and does not affect the run's exit code.