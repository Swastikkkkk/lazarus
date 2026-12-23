Done — no commit made, per the job ("the Surgeon commits your changes"); the one uncommitted path `tests/test-har-coverage.js` is the deliverable, left on `lazarus/job-J16` for the Verifier.

**What was done**

New file `tests/test-har-coverage.js` (tape, echo server from `tests/server.js`, no network, no library/existing-test changes), covering **5 of the 6** untested lines in `lib/har.js`:

- **Line 79** — HAR with `application/x-www-form-urlencoded` mimeType but no `params`: asserts the request succeeds and the server receives an empty POST body (prep resets `postData.text = ''`).
- **Lines 97 + 100** — two tests: (1) integration: `application/json` HAR with invalid JSON text `'{"broken": '`; asserts the server receives the raw text as the body (proof the parse failed and mimeType was forced back to `text/plain`, so the raw-text branch sent it); (2) unit: `har.prep()` with a stub request, asserting `request.debug` was called once with a `SyntaxError`, `mimeType === 'text/plain'`, `jsonObj === false`.
- **Line 111** — direct unit test of `Har.prototype.options` with no `har` property (the only way to reach it: `request.js` only calls it when `options.har` is truthy); asserts the identical options object is returned untouched.
- **Line 119** — HAR given as a full log (`{log: {entries: [entry]}}`); asserts the first entry is processed: server sees `PROPFIND` and the `x-foo: Bar` header.

**Line 136 left, with a real bug found:** it is unreachable. `lib/har.js` does `if (!validate.request(har))`, but the installed `har-validator@5.1.5` has `main: lib/promise.js`, so `validate.request()` always returns a Promise — always truthy — and validation never gates anything. Worse, a genuinely invalid HAR produces an unhandled rejected promise; I verified with a local node probe that this crashes the process (Node 22 unhandled-rejection behavior). I did not test that path since it would kill the test process, and did not change the library.

**Verification**

- New tests alone: `timeout 60 tape tests/test-har-coverage.js` → 15/15 pass (re-run after the final edit).
- Full suite via `LAZARUS_PATIENT_TEST_COMMAND` (`npm run test-cov`), output to file: **1567 pass, 2 fail** — the same 2 failures as the pre-change baseline (assertions 321/322, test "multipart formData + basic auth"); no new failures.
- `standard tests/test-har-coverage.js` exits 0 (only the repo's usual `no-var` warnings, which existing test files also produce).

Nothing remains; the done condition holds.

Final check recorded: `tape tests/test-har-coverage.js` → exit 0, `# ok` (15/15); `standard tests/test-har-coverage.js` → exit 0. The earlier "failed" lint was the pre-fix run (missing trailing newline); it was fixed and re-verified since.

**Task summary**

- Added `tests/test-har-coverage.js` only — no library or existing-test changes. It covers **5 of the 6** untested lines in `lib/har.js`:
  - **79**: urlencoded HAR without `params` → empty POST body asserted at the echo server.
  - **97 + 100**: invalid-JSON `application/json` HAR → raw text sent as body (integration) plus a unit test asserting `request.debug` receives the `SyntaxError`, `mimeType` forced to `text/plain`, `jsonObj` stays `false`.
  - **111**: direct unit test — `Har.prototype.options` with no `har` property returns the identical options object (only reachable this way; `request.js` guards on `options.har`).
  - **119**: full HAR log → first entry applied (server sees `PROPFIND` + `x-foo: Bar`).
- **Line 136 left, unreachable — real bug found**: `if (!validate.request(har))` can never fire because `har-validator@5.1.5`'s main is `lib/promise.js`, so `validate.request()` always returns a Promise (truthy); validation never gates the request. An actually-invalid HAR instead yields an unhandled rejected promise, which I verified crashes the process on this Node version. Not tested (it would kill the suite); library untouched per instructions.

**Checks**

- New tests: 15/15 pass (re-run after the final edit).
- Full suite via `LAZARUS_PATIENT_TEST_COMMAND` (`npm run test-cov`): 1567 pass, 2 fail — identical to the pre-change baseline (assertions 321/322, "multipart formData + basic auth"); no new failures.
- Lint of the new file: exit 0 (only the repo's usual `no-var` warnings, same as existing tests).

No commit made, as the job directs the Surgeon to commit; the single uncommitted path is the new test file, left on `lazarus/job-J16` for the Verifier. Done condition holds.