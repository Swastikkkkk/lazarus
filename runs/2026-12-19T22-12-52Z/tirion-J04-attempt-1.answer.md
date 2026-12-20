Done. The done condition holds — `npm audit` reports no critical or high advisories and no uglify-js at all.

**Changes (package.json only; left uncommitted on `lazarus/job-J04` for the Verifier):**
- Removed `"taper": "0.4.0"` from devDependencies (it pulled in uglify-js, which has no patched version).
- Updated the only script naming it: `"test-ci": "taper tests/test-*.js"` → `"tape tests/test-*.js"` — tape was already a devDependency and `test-cov` already used that exact pattern.

**Verification:**
- `npm install` run once (`LAZARUS_PATIENT_INSTALL_COMMAND` was unset); install succeeded, 782 packages.
- `npm ls taper uglify-js` → empty; no `taper`/`uglify-js` in the generated lockfile (which is git-ignored here, so only package.json changes).
- No other script, test, or CI config references taper (checked `tests/`, `.travis.yml`; only historical CHANGELOG.md and a CONTRIBUTING.md dev-doc mention remain, left untouched as out of scope).
- Ran one test file with the new runner: `tape tests/test-emptyBody.js` → 9/9 pass.
- Final `npm audit` (run once): 25 vulnerabilities, all low/moderate (minimatch via nyc/test-exclude, uuid via codecov, etc.), zero critical/high, zero uglify-js. Those residuals are outside this job's scope.

Assumption: followed the job title's suggested taper→tape swap since nothing else needs taper; runtime dependencies untouched.