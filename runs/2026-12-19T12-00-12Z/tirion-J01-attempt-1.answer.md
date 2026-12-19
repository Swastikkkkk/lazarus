**J01 complete — done condition met.**

## What was done
Added a scoped npm override in `package.json` (the only file changed; commit left to the Surgeon as instructed):

```json
"browserify-istanbul": {
  "istanbul-lib-instrument": "6.0.3"
}
```

## Why this shape
- Advisory: **GHSA-67hx-6x53-jw92** (critical), `babel-traverse <7.23.2`, reached via `browserify-istanbul@3.0.1` → `istanbul-lib-instrument@1.10.2` → `babel-template@6`/`babel-traverse@6.26.0`.
- No `babel-traverse` ≥7.23.2 exists on the registry (max published: `7.0.0-beta.3`), so pinning babel-traverse itself to a clearing version is impossible; the only way to clear audit is to remove it from the tree.
- `browserify-istanbul` is not downgraded (per the constraint). Instead its `istanbul-lib-instrument` is overridden to `6.0.3` — a babel-6-free version (uses `@babel/core`/`@babel/parser`) already proven safe in this tree (nyc resolves it). The override is scoped under `browserify-istanbul`, so nyc (ili ^6) and karma-coverage (ili ^5) are untouched. The babel-6 chain is used only by the browser-coverage script (`tests/browser/karma.conf.js`), which the night's tests don't run.

## Verification
- `npm install` (no `LAZARUS_PATIENT_INSTALL_COMMAND` set): success, 790 packages, exit 0.
- Final `npm audit` (run once): **no babel-traverse entry at all**; criticals dropped 7→3. Remaining critical/high advisories (form-data, request, uglify-js, taper, etc.) are other packages outside this job's scope.
- `node_modules/babel-traverse` and `babel-template` absent; lockfile has no babel-traverse nodes; `browserify-istanbul` resolves `istanbul-lib-instrument@6.0.3`.
- `package-lock.json` is gitignored in this repo (`.gitignore:5`), so `git status` shows only ` M package.json` — consistent state for the Verifier.

No source/test files touched; no test files cover this dev-dependency-only change, so none were run. Assumption: "newest version in the current major that clears the advisory" was applied to the overridden package (`istanbul-lib-instrument`), since no `babel-traverse` release clears it; chose 6.0.3, the newest major already in-tree and audit-clean.