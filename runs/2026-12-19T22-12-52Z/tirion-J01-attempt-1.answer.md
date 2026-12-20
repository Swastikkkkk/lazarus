Done condition met. Summary:

**Change** (only `package.json`; no commit — left for the Surgeon):
- Added `"babel-traverse": "7.0.0-beta.3"` to the existing `overrides` block, alongside the prior overrides (`@tootallnate/once`, `ajv`, etc.).

**Why this version:** the advisory path was `browserify-istanbul@3.0.1 → istanbul-lib-instrument@1.10.2 → babel-traverse@^6.18.0` (resolving to 6.26.0, which audit flagged). `babel-traverse` has no stable 7.x — its last published release is 7.0.0-beta.3 (stable 7.x lives only under the `@babel` scope), so that's the only version outside the flagged 6.x range. browserify-istanbul was **not** downgraded, per the job.

**Verification:**
- `npm install` (LAZARUS_PATIENT_INSTALL_COMMAND unset): 827 packages, succeeded; it also created `package-lock.json` (none existed before).
- `npm ls babel-traverse` → `babel-traverse@7.0.0-beta.3 overridden` in the browserify-istanbul chain.
- `npm audit --json`: **zero vulnerabilities for babel-traverse** — done condition holds.

**Out of scope / notes:** audit still reports other high/critical advisories (form-data, request, tap, taper, uglify-js, bunker, shelljs…) — none are babel-traverse, and this job covers only babel-traverse. No tests were run: the change is dependency-only, and babel-traverse is reachable only through browserify-istanbul (used by the browser test script, not the night's `test-ci` run), so no source/test files were touched. Remaining uncommitted state: modified `package.json` and new `package-lock.json` for the Surgeon to commit.