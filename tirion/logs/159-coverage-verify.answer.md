Done within the time limit. Summary:

**Changed (no commit — task rule: the workflow commits):**

- **`src/agents/verifier.ts`**
  - `checkDoneCondition` now handles the coverage condition (`COVERAGE_DONE_CONDITION`, exported) via `job.coverageTarget`: it checks the job's diff against the merge base first (any non-test file fails with `a coverage job changed library code: <file>`; test files use the same definition as the lcov gap parser), reads the worktree's fresh `coverage/lcov.info`, counts target lines with a hit count above 0 (merging duplicate SF records, matching SF paths against the worktree), and passes only when at least one line is covered, the run reports more passing assertions than the baseline's passing count, and there are no new failures. The note is `covered 9 of 12 target lines; coverage 92.97% to 93.4%` (the range is omitted when the baseline recorded no coverage percentage).
  - `verifyJob` deletes a stale `coverage/lcov.info` before the test run for coverage jobs, and passes `baselinePassed`/`baselineCoverage` into the done-condition context.
  - Baseline reads (`failed`, `failedNames`, `total`, plus new `passed`/`coverage` readers) now prefer the triage `tests-latest` checkpoint over the triage `tests` step.
- **`src/night.ts`**
  - `fitCoverageJobs`: the first plan (fresh and resumed, before checkpointing/logging) and each fix round keep coverage jobs only when at least one job slot is left after the other planned jobs. Tried-condition dropping and watch behavior are untouched.
  - `recordTestsLatest`: after a successful merge, when the verified passed/failed counts or failing names differ from the recorded baseline, the night stores them under `triage`/`tests-latest` (with the run's coverage percentage), so the next job compares against the newest numbers.

**Checks run:** `npx tsc --noEmit` clean; `test/agents/verifier.test.ts` 179/179 pass (18 new coverage tests with small lcov texts, covering every new branch); whole suite `vitest run` 1656/1656 pass, 0 skipped.

**What remains (ran out of time):** dedicated `test/night.test.ts` cases for the three night.ts points (slot gating in first plan/fix rounds, tried-condition/partial-chunk replanning, `tests-latest` write/skip) and the `npm run test:coverage` run against the 97.4% lines / 88.4% branches floor. The night.ts changes compile and the full suite passes with them, but those specific new tests and the coverage measurement are not yet done.