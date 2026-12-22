Done. Everything is green; no commit is made, per the task's standing rule ("Do not run git commit or git push. The workflow commits.").

## What changed

**`src/agents/verifier.ts`**
- **Rule 1 (crashed run is never a fix):** `verifyJob` now reads the baseline assertion total (passed + failed) from the triage "tests" checkpoint (`readBaselineTestTotal`, only when both are finite numbers) and compares it with the assertions each run executed (`countAssertionsRun`). Fewer ran → the one retry runs for this reason too (extended gate in the name-comparison block, plus a standalone retry for the no-baseline-names path, including its timeout rejection). The larger total of the two runs decides; still smaller → reject with exactly `only X of Y baseline assertions ran, so the result cannot be trusted`. Holds for every job. No baseline total / no parsed counts behave as before, **except** a target-test job with no parsed counts now fails (`the target tests cannot be compared: the test run reported no test counts`).
- **Rule 2:** `checkTargetTestsDoneCondition` compares counts by consumption — a name in `targetTests` twice failing once is one fixed and one left (partial-fix note) instead of counting both as still failing.

**`src/night.ts`** (only `preCheckTargetTests`, plus its `parseTestOutput` import)
- **Rule 3:** the pre-check run must parse counts, must cover the triage baseline total, and targets are compared by per-name counts; otherwise the job runs as normal (logged as `job.precheck.error`).

## Tests

- 21 new tests: 9 in `verifier.test.ts` (reject/accept/retry-smaller/retry-timeout/retry-inside-name-comparison, target job with and without parsed counts, duplicate-target count cases) and 12 in `night.test.ts` (already done, still failing, duplicated-target count, install failed, timeout, unreadable names, crashed run without counts, crashed run with too few assertions, two no-usable-baseline-total variants, undefined/empty targetTests).
- One existing fixture adjusted, not weakened: `"passes when the run fails fewer tests than the baseline"` used a 5-assertion run against an 8-assertion baseline, which the new guard rejects by design; the run now keeps the baseline total (2 failed | 6 passed of 8), preserving the test's intent.
- **Full suite: 1606 passed (1606), 45 files, 0 failed, 0 skipped**; `npx tsc --noEmit` clean; `npm run build`/`test:coverage` exit 0.

## Coverage

- Overall: **97.52% lines / 89.00% branches** (thresholds ≥97.4 / ≥88.4 met).
- Touched files: `src/agents/verifier.ts` **99.10% lines / 90.89% branches**; all new code fully covered (the only uncovered lines in the two files are pre-existing paths outside the diff).

Nothing remains; nothing fails.