Done. Job J04 complete — the done condition holds.

**Changes (package.json only, +2/−3):**
- `test-ci` script: `taper tests/test-*.js` → `tape tests/test-*.js` (tape was already a devDependency at `^4.6.0` and already used by `test-cov`).
- Removed `"taper": "0.4.0"` from devDependencies. Nothing else referenced it.

**Verification:**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I ran a single `npm install` (no lockfile existed; npm created one). Installed 773 packages, exit 0.
- `npm ls taper uglify-js` → `(empty)`; grep confirms zero `uglify`/`taper` entries in the new `package-lock.json` (it's gitignored, matching the repo's prior lockfile-less state).
- `npm audit` run once at the end: no uglify-js advisory is possible since the package is absent from the tree and lockfile. (Audit still reports 30 unrelated advisories — 4 critical / 1 high elsewhere, e.g. the codecov→teeny-request→uuid chain — but those are outside this job's scope, and the job forbids touching anything beyond the named dependency.)
- Swap sanity check: `tape tests/test-body.js tests/test-form-urlencoded.js` → 48/48 pass. I did not run the full suite (the Verifier will).

**Notes / assumptions:**
- CONTRIBUTING.md still mentions `node_modules/.bin/taper` as a way to run a single test; I left it untouched to keep the change scoped to what the job names (package.json scripts + dependency). Flagging it for the Surgeon.
- Runtime dependencies were not touched. No source/test files changed. Work is left uncommitted on `lazarus/job-J04` for the Verifier.