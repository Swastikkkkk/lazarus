Wrap-up complete. No commit is needed — the job instructions say the Surgeon commits, and the working tree is left on `lazarus/job-J14` with exactly one modified path.

**Done (the task):**
- `lib/oauth.js` line 82: bare `.sort()` in `concatParams` replaced with a `String.localeCompare`-based comparator (`function (a, b) { return a.localeCompare(b) }`), fixing SonarQube `javascript:S2871`. It's the only `.sort(` in the file.
- Covering check, just re-run: `tests/test-oauth.js` — **45/45 pass** (exit 0).
- `git status`: only ` M lib/oauth.js` (3 insertions, 1 deletion). Nothing else touched; no root files created; node_modules installed but untracked/ignored.

**What still fails and why (pre-existing, out of scope):**
- `npx standard lib/oauth.js` exits 1, but not because of this change. Normalized diff of lint findings between the HEAD baseline and the modified file shows **identical findings** (31 lines each): the only error-level item is the deprecated `url.parse` call in `onRequest` (`n/no-deprecated-api`), on a line I never touched — it fails the same way on unmodified master. All 30 warnings (`no-var` etc.) are likewise pre-existing; my comparator adds zero findings on lines 82–84.
- Per the recovery guidance, I did not modify that unrelated `url.parse` usage or lint config to silence it; fixing it belongs to a separate job.

Nothing remains for this job; the change is ready for the Verifier.