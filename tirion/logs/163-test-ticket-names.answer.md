Done. All checks pass.

**What changed** (only `src/jira/titles.ts` and `test/jira/titles.test.ts`):

- `titleForConcern`'s `tests` case now calls a new `testsTitle(job.title)`:
  - Title names a file after "in" → count from the title plus the file's base name: `Fix the 10 failing tests in tests/test-https.js` → `Fix 10 failing tests in test-https.js` (singular kept for one: `Fix 1 failing test in socket.test.js`); without a count → `Fix failing tests in test-https.js`.
  - `Fix the 3 failing tests with no known file` → `Fix 3 failing tests` (singular form too).
  - Any other tests job (e.g. the whole-suite `Fix the 34 failing tests`) keeps `Get the test suite passing` — existing tests pass unchanged.
- New `failingTestsWord` helper parses the count (`\b(\d+)\s+failing tests?\b`); new `genericTitle` case makes the over-60-char fallback for tests `Fix failing tests` (limit itself untouched), verified with a 60-char file name.
- Five new tests cover every form, the summary with the job id (`Fix 3 failing tests in test-https.js (J02)`), and the long-name fallback; every new branch is exercised.

**Verification:** changed file 35/35 first, then full suite with coverage: **1644 tests passed, 0 skipped**, 45 files; overall **97.5% lines / 89.09% branches** (above the 97.4/88.4 floor). `src/jira/titles.ts` itself: 96.05% lines / 96.2% branches (the three uncovered lines are the pre-existing deps/bugs/coverage generic cases). `npx tsc --noEmit` and `npm run build` clean. No commits made, per the workflow rules.