Done. Job J03 complete — the done condition holds.

**What changed:**
- `package.json`: `"standard": "^9.0.0"` → `"standard": "17.1.2"` (devDependencies) — the only tracked file modified.
- No `package-lock.json` existed before; `npm install` generated one (it's gitignored, pins standard 17.1.2, shelljs absent from it). Left in place as a harmless ignored artifact.

**Verification:**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset → installed once with `npm install` (1 of the allowed 2 installs; no `npm view` needed).
- `npm audit` run once at the end: **no shelljs advisories** — shelljs is no longer in the dependency tree at all (it came in via the old standard chain). Done condition met.
- `standard --version` → 17.1.2; library smoke check (`require('./index.js')`) loads fine.

**Notes:**
- The remaining 25 audit findings (elliptic, glob/minimatch, uuid via codecov/teeny-request) are unrelated to shelljs and outside this job's scope.
- No test files run: `standard` is a lint-only devDependency (the `lint` script), and the night's `test-ci` (tape) doesn't exercise it, so no test file covers the change; no source/test files touched.
- Work left uncommitted on `lazarus/job-J03` for the Surgeon/Verifier.