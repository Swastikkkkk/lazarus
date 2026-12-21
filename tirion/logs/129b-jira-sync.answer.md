Done — everything passes.

**What changed:** `src/jira/sync.ts` (new: `createJiraSync` turning night log events into Jira tickets — per-job ordered promise chains, `lz-<night>-<job>` label dedupe across resumed nights, the full event→status/label/comment mapping, missing-status fallback comment with one warn per status, 300-char first-line comments with paths shortened, all Jira errors routed to `warn`) and `test/jira/sync.test.ts` (new: 6 tests — the full small-night call sequence, restart replay creating none, missing "Gate" status, client-failure warn with chain recovery, `jira.*` and pre-`night.started` events ignored, comment cutting). Nothing else was touched; no commit (the workflow commits).

**Checks:** `npm run build` clean · `npx tsc --noEmit` clean · full suite **35 files, 1294 tests, all passing, none skipped** · `npm run test:coverage` passes thresholds.

**Coverage:** `src/jira/sync.ts` 113/115 lines = **98.3%**; `test/jira/sync.test.ts` is test-only. The two uncovered lines are the defensive `unknown` fallbacks (non-Error throw message and empty-key guard).