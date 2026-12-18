Done. The diff is exactly the one intended line.

## J19 complete — browserify updated to latest

**Change** (only file touched: `package.json`, single line):
```
-    "browserify": "^13.0.1",
+    "browserify": "^17.0.1",
```
`17.0.1` is the current latest on the registry. No source files touched; nothing committed (left on `lazarus/job-J19` for the Surgeon/Verifier).

**Install** (2 of the allowed 2):
1. `npm install --save-dev browserify@17.0.1` → **ERESOLVE**: `karma-browserify@5.3.0` declares peer `browserify@">=10 <17"`.
2. Re-ran with `--legacy-peer-deps` (this repo's documented workaround; keeps the `overrides` block intact) → success, 758 packages. `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so plain npm was used. No pre-existing lockfile; npm generated one that is gitignored.

**Done condition — met:** `npm outdated` no longer lists `browserify` (installed `17.0.1` = latest). Verified by exact package-name match; the remaining hits (`browserify-istanbul`, `karma-browserify`, …) are separate packages outside this job's scope.

**npm audit (run once, at the end):** 38 vulnerabilities, all pre-existing in this old tree (request itself is deprecated, plus tough-cookie/uuid/form-data/etc.). **browserify has no direct advisory** — the two browserify-adjacent entries (`glob`, `elliptic`) are transitive and their ranges already covered 13.0.1, so the bump is audit-neutral.

**Covering check:** browserify is used only by the karma browser test (`tests/browser/test.js`), which I bundled with browserify 17.0.1 → exit 0, clean 2.7 MB bundle. The karma run itself can't execute here because this repo stubs `phantomjs-prebuilt` → `caseless@0.12.0` (no PhantomJS binary) — a pre-existing limitation, not from this change.

**Caveat for the Verifier:** `karma-browserify@5.3.0` still peers `browserify <17`, so the browser-test toolchain has a peer mismatch that `--legacy-peer-deps` worked around. Bundling itself works; if the browser suite is run in an environment with a real browser, that peer cap is the thing to watch. Stopping here since the done condition holds.