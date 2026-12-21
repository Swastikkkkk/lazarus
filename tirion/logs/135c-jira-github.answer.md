Everything is done and verified; nothing further to run. Summary:

**What changed** (only the two requested new files, no commit — the workflow commits):

- `src/jira/issues.ts` — `createIssueTracker({ env, fetch })` returns `null` unless `LAZARUS_ISSUES_REPO` and `GITHUB_TOKEN` are set. Over the GitHub REST API with a Bearer token:
  - `openIssue({ title, body, labels })` → `POST /repos/{repo}/issues`, returns `{ number, url }`
  - `comment(number, text)` → `POST .../issues/{n}/comments`
  - `close(number, text)` → comments, then `PATCH .../issues/{n}` with `{ state: "closed", state_reason: "completed" }`
  - `label(number, name)` → `POST .../issues/{n}/labels`
  - `findIssueByMarker(marker)` → `GET /repos/{repo}/issues?labels=night-job&state=all&per_page=100`, matches on title or body, returns `{ number, url }` or `null`
  - Non-2xx throws an Error carrying only method, path and status — never the token.
- `test/jira/issues.test.ts` — 13 tests with a queued fake fetch: null when repo/token missing or blank (and no fetch called), exact method/path/body/Bearer header for `openIssue`, `comment`, `close` (comment first, then PATCH closed/completed) and `label`; marker found via body and via title, `null` when absent or list empty; 403 error contains path + "403" but not the token, "Bearer" or the response body.

**Verification** (all passed, nothing changed since):

- New tests first: 13/13 pass, 0 skipped.
- `npx tsc --noEmit`: clean.
- Full suite with coverage: 39 test files, all passed; thresholds met. Coverage of the touched file `src/jira/issues.ts`: 100% statements, 100% functions, 100% lines, 80.64% branches (the uncovered branches are defensive response-shape guards, mirroring `client.ts`'s style).

No remaining work or failures.