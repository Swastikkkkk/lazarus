Done. Job J21 is complete; work is left uncommitted on `lazarus/job-J21` for the Surgeon (the job forbade committing).

**Change (4 files, +3/−17):**
- `package.json`: `"form-data": "~2.3.2"` → `"^4.0.7"` (latest is 4.0.7). No lockfile existed; repo gitignores `package-lock.json`, so none was created.
- Installed once with `npm install --legacy-peer-deps --no-package-lock` (the peer conflict is verified: devDeps pin `browserify ^17` but `karma-browserify@5.3.0` peers `<17`).

**Done condition met:** `npm outdated` no longer lists `form-data` (direct dep resolves to 4.0.7). Remaining outdated entries are other deps whose latest sits outside their declared ranges — out of scope for this job.

**Test adaptations** (only because the new version broke them — proven by temporarily swapping in form-data 2.3.3 via `npm pack`, not an install, for baselining; no `lib/` source touched, `request.js` works unmodified with 4.x):
- `tests/test-form-data.js`, `tests/test-form.js`: boundary regex `\d+` → `[0-9a-f]+` — 4.x generates hex boundaries (`crypto.randomBytes(12).toString('hex')`) vs 2.x digits-only; the old regex failed ~37.5% of runs.
- `tests/test-form-data-error.js`: removed the "should throw on null value" test — 4.x stringifies null instead of throwing (the test's own TODO said to remove it at that point), and the non-throwing stray request crashed the process after cleanup.

**Verification:** `test-form.js` 19/19 pass; `test-form-data-error.js` 2/2 pass; `test-form-data.js` 43/45 across repeated runs — the 2 failures (multipart + basic auth, statusCode 400) are **pre-existing**: they fail identically under the 2.3.3 baseline, so they're a Node 22 environment issue, not from this update, and I left them per the job's scope. `npm audit` run once at the end: 42 vulnerabilities, all in legacy dev chains (codecov/teeny-request/uuid, tap/taper, etc.), no form-data entries. Full suite left for the Verifier.