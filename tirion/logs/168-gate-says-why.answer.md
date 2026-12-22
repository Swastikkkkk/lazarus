Done. All checks pass; per the standing rules I made no commit (the workflow commits) and touched only `src/agents/gate.ts` and `test/agents/gate.test.ts`.

**What changed**

- `src/agents/gate.ts`: when the quality-gate poll returns `ERROR`, `runGate` now reads new issues (`GET /api/issues/search` with `componentKeys=<project>`, `resolved=false`, `inNewCodePeriod=true`, `ps=50`, plus `branch=<job branch>` only in branch mode; same auth header, `fetchImpl` and `baseUrl` as `checkSonarIssues`) **before** `finishGate` logs the result and before the main-mode restore scan starts. Reasons become one line per failing condition (`SonarQube gate: new_reliability_rating is 4, must be at most 1`; comparator `LT` → "must be at least"; falls back to the condition's own error text, then the generic line), then up to 10 issue lines (`rule in file line N: message`), worst severity first, job-changed files first (read from the job worktree via `merge-base` + `diff --name-only`, injectable `gitRunner`, any git failure → no preference), messages cut to 200 chars and token-redacted, then `and N more`. No issues or a failed request adds nothing and never throws; no failing conditions keeps today's text; the token never appears in a reason.
- `test/agents/gate.test.ts`: 19 new tests covering every point, including the call order (issues read after the gate poll, before the restore scan's scanner call and before the logged `gate.result` carries them). Existing assertions only changed where they checked the old generic ERROR text; two of my own new expectations were corrected during the run.

**Results**

- `npx tsc --noEmit`: clean.
- `npm run test:coverage`: 46 files, **1698 tests passed, 0 skipped**; overall coverage **97.41% lines / 89.11% branches** (above the required 97.4% / 88.4%).
- `src/agents/gate.ts`: 95.48% lines / 85.33% branches; the remaining uncovered lines are pre-existing regions outside the new code.