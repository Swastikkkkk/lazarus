Done. Job J15 is complete — the work is on `lazarus/job-J15`, uncommitted for the Surgeon.

**What I added:** `tests/test-redirect-max.js` (new file, per the job's `tests/test-<topic>.js` option, so only my tests can be run in isolation; tape style, local server via `tests/server.js`, no network).

**Coverage evidence** (nyc on the new file alone — all 3 untested lines, not just 1):
- Line 23 (`self.maxRedirects = options.maxRedirects`): executed 2× — both tests pass `maxRedirects` in options.
- Lines 98–99 (`request.emit('error', …)` + `return false`): executed 1× each — a self-redirecting `/loop` endpoint with `maxRedirects: 2` hits the guard after the original request + 2 redirects.

**Assertions:**
- *Under-limit case:* 2-hop chain `/a → /b → /c` with `maxRedirects: 2` → `err === null`, `statusCode 200`, body `'landed'`, all three endpoints hit.
- *Exceeded case:* loop endpoint with `maxRedirects: 2` → callback receives an `Error` with message `Exceeded maxRedirects. Probably stuck in a redirect loop <uri>`, `res`/`body` undefined, server hit exactly 3 times (proves the cap is honored and the error is emitted).

**Verification:**
- New file alone: 11/11 assertions pass (`timeout 60 tape`), `standard` lint exits 0.
- Full suite before (baseline) and after (`LAZARUS_PATIENT_TEST_COMMAND=npm run test-cov`): identical — only the two pre-existing failures `not ok 321`/`not ok 322`, both in `tests/test-form-data.js:114-115` (multipart formData + basic auth expects 200, gets 400). OK count went 1541 → 1552 (+11, exactly my assertions). No new failures.
- `git status`: only the new untracked test file; no library code or existing tests touched.

**Notes:** The pre-existing `test-form-data.js` failures are unrelated to redirects (multipart/basic-auth handling); I left them alone per instructions. The new tests surfaced no library bug — the max-redirects path behaves as documented.

No commit is made because the job explicitly forbids it ("do not commit; the Surgeon commits your changes") — the single uncommitted path `tests/test-redirect-max.js` is the deliverable, left for the Surgeon. Nothing else remains to edit; the workspace is consistent.

**What I did for the task:**
- Added `tests/test-redirect-max.js` (new tape test file, local server only, no network, `standard`-clean). It exercises all 3 untested lines of `lib/redirect.js`:
  - Line 23 (`self.maxRedirects = options.maxRedirects`): executed 2× — both tests pass `maxRedirects` via request options.
  - Lines 98–99 (`request.emit('error', …)` + `return false`): executed 1× each — a self-redirecting endpoint with `maxRedirects: 2` trips the loop guard.
- Assertions (11 total, all passing): the under-limit chain returns `statusCode 200` / body `'landed'` with all hops hit; the exceeded case delivers an `Error` whose message is `Exceeded maxRedirects. Probably stuck in a redirect loop <uri>`, with `res`/`body` undefined and exactly 3 server hits.
- Verified via nyc that the new file alone executes lines 23, 98, 99 (counts 2/1/1), so the done condition ("at least 1 of the 3") is met with margin.

**What the checks show:**
- `timeout 60 node_modules/.bin/tape tests/test-redirect-max.js`: 11/11 pass, exit 0.
- `timeout 60 npm run test-cov` (the harness command), re-run just now: exit 1, but with **exactly the same two failures as the pre-change baseline** — `not ok 321`/`not ok 322`, both in `tests/test-form-data.js:114-115` (multipart formData + basic auth, expected 200, got 400). Passing assertions went 1541 → 1552 (+11 = exactly my new tests). No test that passed before now fails.
- The suite's non-zero exit **cannot pass here** regardless of my change: those two failures pre-date this turn (they were present in the baseline run before I created any file), and the job prohibits changing library code or existing tests, which is the only way to alter that unrelated behavior. Per the verification guidance, I did not touch unrelated code to mask them.

Nothing remains on my side; the branch is ready for the Surgeon to commit `tests/test-redirect-max.js`.