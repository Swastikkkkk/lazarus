All 119 tests in the changed file pass (the EROFS message is vitest's reporter failing to write a GitHub step summary to a read-only temp path — unrelated to test results; exit code 0). No commit is made: the task rules say the workflow commits, never the run.

## What changed

**`src/night.ts`** — `plannerVitals` now lowers the sonar metrics alongside the issues it takes out:
- Removed issues are collected (`removedIssues`) and passed to a new `lowerMetricsForRemoved`, which lowers each matching metric by one per taken-out issue: `VULNERABILITY`→`vulnerabilities`, `CODE_SMELL`→`codeSmells`, `BUG`→`bugs` (via a `REMOVED_ISSUE_METRIC` map). `null` stays `null`; nothing drops below 0.
- The reduction lands only on the copy handed to the planner; the night's vitals, the log and the report keep the full numbers. The `planner.known_no_safe_fix` event is unchanged.

**`test/night.test.ts`** — new tests through `runNight` with fakes and the temporary state dir, using the real deterministic `planJobs` behind a spy so per-file and per-metric fallback are genuinely exercised:
- Both findings known → zero Sonar jobs (neither per file nor per metric); planner's vitals show empty issues and metrics lowered to 0; the night's vitals stay complete.
- One known, one open → only the open one is planned; its metric lowered by 1.
- The `triage.vitals` event in the log still carries both issues and full metrics (fake triage logs like the real `buildVitals`), while the planner saw the reduced copy.
- Second night (separate `LAZARUS_RUN_ID`, same state dir) knows what the first night refused: plans only the sha1 job, `known_no_safe_fix` names night-2026-12-19.
- Coverage jobs: dropped when `NIGHT_MAX_JOBS` leaves no slot, kept and run when one slot is left; a partly covered chunk returns next round with its new line list (asserted via the round-1 checkpoint and the vitals the planner saw).
- `tests-latest`: written after a merge with changed counts; not written when counts match or are unparseable (null).
- `night.no_safe_fix_memory_failed` logged once when `LAZARUS_STATE_DIR` sits under a regular file; the night still finishes.

## Verification status

- `npx tsc --noEmit` — clean (after the src change).
- `npx vitest run test/night.test.ts` — 119 passed, 0 failed, 0 skipped.
- **Remaining (not run before the time limit):** the full suite with coverage (`npm test`, `npm run test:coverage`). The changed-file run is green; the full suite was the next step.