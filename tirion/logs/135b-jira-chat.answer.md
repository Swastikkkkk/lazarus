Task complete. Everything passes:

**Changed** (only the two new files, per the prompt):
- `src/jira/notify.ts` — `createJiraNotifier({ env, fetch })` (null unless `JIRA_CHAT_UPDATES="1"` and a webhook URL is set; parallel 10 s-timeout POSTs of `{ content }`/`{ text }`, failures answered `false`, never thrown, URLs never leaked) and `formatLine` with the exact 🎫/🆕 one-line formats, four agent display names, 200-code-point cap.
- `test/jira/notify.test.ts` — 15 tests: gating nulls, both webhook bodies, failing webhook → `false` without throwing or logging the URL, 10 s timeout via fake timers, exact creation/move lines.

**Checks** (all run this turn, exit codes verified directly):
- `npx vitest run test/jira/notify.test.ts` → 15/15 passed, 0 skipped
- `npx tsc --noEmit` → clean
- `npm run build` → exit 0
- `npm test` → 39 files, **1370 tests passed**, 0 failed/skipped
- `npm run test:coverage` → exit 0; overall **96.81% lines** (threshold 80%)

**Coverage of touched file**: `src/jira/notify.ts` — 33/33 lines (100%), 26/29 branches (~90%).

Notes: the vitest run prints an EROFS warning about the GitHub Actions step-summary file (read-only in this sandbox) — environmental noise; vitest exits 0. No commit made, per the repo rule that the workflow commits.