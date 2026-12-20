Done. Job J01 complete, left uncommitted on `lazarus/job-J01` for the Surgeon/Verifier.

**What was wrong:** GHSA-67hx-6x53-jw92 (critical, `<7.23.2`) hit `babel-traverse@6.26.0`, pulled in transitively by `browserify-istanbul@3.0.1` → `istanbul-lib-instrument@1.10.2` / `babel-template@6.26.0`. No `babel-traverse` release clears the range (newest is 7.0.0-beta.3, still `<7.23.2`), so a plain version pin was impossible.

**Fix (1 line in `package.json`, overrides block):**
```json
"babel-traverse": "npm:@babel/traverse@7.29.20"
```
- Aliases `babel-traverse` to the maintained `@babel/traverse` — newest 7.x (7.29.20), outside the advisory range. Alias overrides were already an established pattern in this file (`phantomjs-prebuilt`).
- Used 3 `npm view` lookups (the allowed max) to pick the version; kept `browserify-istanbul@3.0.1` (no downgrade to 2.0.0).
- `browserify-istanbul` is only used by `tests/browser/karma.conf.js` (the `test-browser` script), so even if the Babel-7 API mismatch bites there, the night's `test-ci` path is unaffected — no source replacement needed.

**Verification:**
- `npm install` (1 of 2 allowed installs) succeeded; lockfile resolves both nested slots to `@babel/traverse@7.29.20`.
- Final `npm audit`: **0 critical/high for babel-traverse** (no babel-related advisories at all); totals dropped 41→37, criticals 7→3. Remaining advisories are other packages, out of this job's scope.
- `package-lock.json` and `node_modules` are gitignored in this repo, so the only tracked change is `package.json`. No tests run (none cover a dependency-manifest change; Verifier runs the suite).

Assumption: "maintained version outside the advisory range" is satisfied via the npm-alias override since the `babel-traverse` package itself has no such version.