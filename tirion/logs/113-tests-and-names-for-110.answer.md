Done. No commit is made on purpose — the run rules say the workflow commits, never this run (the 5th dirty path, `tirion/logs/available-models.txt`, was already dirty before I started and `tirion/` is off-limits).

**What changed**
- `src/agents/verifier.ts` (the only source change): the audit-chain package list now splits on `/,|\s+and\b|\band\s+/` — commas and the standalone word "and" (with or without a comma before it), trim, drop empties. The old `/,(?:\s*and\s*|\s+)/` left `"babel-template and istanbul-lib-instrument"` glued and never split `"a and b"`.
- `test/agents/verifier.test.ts` (+13 tests): audit chain checker (all clear passes, one still critical fails naming it, moderate-only passes, `"a, b and c"` / `"a and b"` / single name / the babel-traverse bug list all parse, audit failing to start fails) and the per-file Sonar check (changed-vs-merge-base passes with the deferred-to-gate reason, subfolder match, unchanged file fails with "the job did not change …", merge-base and diff failures fail with reasons).
- `test/agents/gate.test.ts` (+8 tests): issues search per file passes when none of the job's rules return; a returning issue fails with `SonarQube still reports <rule> in <file>` (status `SONAR_ISSUES_REMAIN`, `job.rejected` logged, checkpoint failed); HTTP-error and throwing calls fail the gate; branch mode sends the job branch, main mode sends no branch parameter; no logged event contains the token; a job without `sonarIssues` makes no issues call.
- `test/agents/planner.test.ts` (+2 tests): per-file Sonar jobs carry `sonarIssues` matching their prompt note lines (incl. null lines as `null`); security/deps/hotspot jobs carry none.

**Verification** (all mocks/fakes, no network)
- `npx tsc --noEmit` and `npm run build`: clean.
- New tests first, then full suite: **1078 tests passed, 0 failed, 0 skipped** (27 files); `npm run test:coverage` passes thresholds.
- Coverage of touched files: `verifier.ts` 99.1% lines, `gate.ts` 94.3% lines, `planner.ts` 98.6% lines; overall 97.1% lines.