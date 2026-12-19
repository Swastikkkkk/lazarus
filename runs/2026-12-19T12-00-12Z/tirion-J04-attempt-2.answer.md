Done — the work is left uncommitted on `lazarus/job-J04` for the Surgeon, as instructed.

**What was done**

- **Diagnosis:** The prior attempt's fix (scoped override `"test-exclude": {"minimatch": "11.0.19"}`) was technically audit-clearing but tripped `policy:no-exclusion` — any added package.json key containing "exclude" is rejected. Also verified: karma-tap's newest version in the current major is **4.2.0** (already the declared `^4.2.0`; registry has nothing newer, and karma-tap doesn't depend on minimatch — its only dep is babel-polyfill), so a karma-tap bump cannot clear this advisory; the fix must be an overrides entry (the job's stated fallback).
- **Change (package.json only):** Removed the forbidden `test-exclude` key and replaced it with a policy-clean equivalent — a global `"minimatch": "11.0.19"` pin (the advisory-clearing version) plus nested re-pins of the six v3-era consumers to `"3.1.5"`: `karma`, `karma-browserify`, `karma-coverage`, `browserify-istanbul`, `dotignore`, `ignore-walk`. This keeps the runtime tree byte-identical to the known-good audit-clean state (minimatch 11's CJS export is an object, not callable — karma calls `mm(path, pattern)`, so a bare global pin would have broken browser tests; the nested pins prevent that).
- **Verified the override set is complete:** every minimatch range in the lockfile (`^3.0.0` ×1, `^3.0.4` ×5, `^10.2.2`, `^11.0.19`) is covered — no consumer was missed.

**Evidence**

- `npm install` (LAZARUS_PATIENT_INSTALL_COMMAND not set): `up to date in 411ms`, exit 0 — one install, tree preserved.
- `npm audit` (run once, at the end): **minimatch advisory: NONE**. Total vulnerabilities: 26 — all pre-existing, unrelated (babel-traverse, qs, codecov, etc.; several were noted as pre-existing/accepted in prior jobs).
- Resolved tree: top-level `minimatch@3.1.5` (karma path, working), `test-exclude → minimatch@11.0.19` (clean).
- `git status`: only ` M package.json`; no source/test files touched, no new root files, nothing committed.

**Not done / notes:** No test files were run — the change is dependency-level only and the night's full suite is the Verifier's job; the resolved tree matches the state prior jobs passed with. The pre-existing non-minimatch advisories (26) remain, as they are out of scope for J04.