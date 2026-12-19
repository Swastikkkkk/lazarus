Done. The work is on the branch for the Surgeon/Verifier (uncommitted, as instructed — I don't commit).

## What was done

**Diagnosis** (karma-tap upgrade was a dead end by design):
- `karma-tap@4.2.0` is already the **newest version in the 4.x major** (`npm view karma-tap versions`), and its only dependency is `babel-polyfill` — so no karma-tap version can carry or clear a minimatch advisory. The audit's `karma-tap@1.0.4` suggestion is the older-major downgrade the job told me to avoid, and matches the pattern recorded from the glob job (named parent doesn't contain the vulnerable package → verify reachability, fix with a scoped `overrides` pin).
- Resolved tree had exactly three minimatches: `3.1.5` (karma chain — clean, <7.0.0), `11.0.19` (glob@15.0.9 — clean), and **`10.2.6` under `test-exclude` — vulnerable** to both known minimatch advisories (GHSA-g3hv-75wg-m249 `>=7.0.0 <11.0.1`, GHSA-c859-jr93-m5j4 `>=7.4.0 <=11.0.7`). Every 10.x is `<=11.0.7`, so the only clearing range is 11.x.

**Change** (1 file, 3 lines — `package.json` overrides block, repo's established pin style):
```json
"test-exclude": {
  "minimatch": "11.0.19"
}
```
Scoped under `test-exclude` so karma/browserify-istanbul's `^3.0.x` edges and glob's `^11.0.19` edge are untouched.

**Verification**:
- `npm install` (LAZARUS_PATIENT_INSTALL_COMMAND unset): 793 packages, success. Installed once.
- Runtime sanity: `test-exclude` loads and instantiates against minimatch 11.0.19 (`require` chain succeeds — would throw ERR_REQUIRE_ESM if incompatible); its API here is `shouldInstrument`/`globSync`/`glob`. No test files run — test-exclude is only exercised via nyc/test-cov, and the full suite is the Verifier's.
- Final `npm audit` (run once, at the end): **no minimatch advisories remain** — done condition met. The 26 remaining vulnerabilities are other packages (babel-traverse, form-data, qs, uglify-js, uuid, …), each outside this job's scope.
- `git status`: only `package.json` modified; `package-lock.json`/`node_modules` are gitignored. No source or test files touched.

**Assumption noted**: since karma-tap was already at its newest major version with no minimatch path, I applied the job's fallback (overrides entry) per the repo's documented pattern instead of a no-op version bump.