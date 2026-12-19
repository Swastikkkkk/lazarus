Done. The change is minimal and left on `lazarus/job-J06` for the Surgeon to commit.

**Change (package.json only):**
- `test-ci` script: `taper tests/test-*.js` → `tape tests/test-*.js` (tape was already a devDependency and already used by `test-cov`)
- Removed `taper: 0.4.0` from devDependencies. No runtime dependency touched; no source/test file touched.

**Evidence:**
- Install run exactly once (`npm install`; `LAZARUS_PATIENT_INSTALL_COMMAND` was unset) — 788 packages added. `node_modules/taper` and `node_modules/uglify-js` are gone; only `tape` bin remains.
- `npm audit` run once at the end: **zero** `uglify`/`taper` mentions in the dependency tree and the lockfile audit reads, so no critical/high (or any) uglify-js advisory can be reported — done condition holds.
- Smoke test of the new runner on one file: `node_modules/.bin/tape tests/test-isUrl.js` → 17/17 pass, `# ok`. Full suite left to the Verifier as instructed.
- `package-lock.json` did not exist before; the install generated one locally, but it's gitignored, so nothing extra to commit.

**Flags for the Surgeon (out of J06 scope, not changed):**
- `npm audit` still reports 35 other vulnerabilities (1 high, 6 critical, 24 moderate, 4 low) from unrelated dev chains (e.g. `uuid` via `codecov`/`teeny-request`, karma-era packages). The done condition was uglify-js-specific, so I left these alone.
- `CONTRIBUTING.md` still documents `node_modules/.bin/taper` for running a single test file — now stale. Job scope named only package.json scripts, so I didn't edit it; CHANGELOG mentions are historical.

**Assumptions:** swap taper→tape (the job's own suggested replacement); no lockfile existed to update; did not run lint since the night's test command doesn't depend on it and instructions forbid reformatting for linters.