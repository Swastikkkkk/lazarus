Job J02 complete. Done condition holds: **`npm audit` reports no advisories for uuid.**

**What was found**
- Advisory: `uuid` GHSA-w5hq-g745-h8pq ("Missing buffer bounds check in v3/v5/v6 when buf is provided"), affected range `<11.1.1`.
- The vulnerable instance was transitive: `teeny-request` (dev) pulled `uuid@8.3.2`; the direct dep `uuid@^14.0.3` was already clear.
- Version rule: the lowest clearing version is **11.1.1**, and it is also the newest version in the 11.x line where the fix landed (no version in any affected major clears, so both readings of the selection rule converge on 11.1.1). Used 2 of the 3 allowed `npm view` lookups.

**Changes (on `lazarus/job-J02`, uncommitted for the Surgeon)**
- `package.json`: added `"uuid": "11.1.1"` to `overrides` (flat entry, matching the file's existing convention). The direct dependency was also set to `"uuid": "11.1.1"` because npm rejects an override for a directly-depended package unless both specs are identical (EOVERRIDE). Source uses only `uuid().v4` — stable across these majors.
- `package-lock.json`: did not exist; created by the lockfile-only resolve and updated by the install. Note it is gitignored in this repo (`.gitignore:5`), so it won't appear in `git status`.
- No source or test files touched.

**Verification**
- `npm install` run once (LAZARUS_PATIENT_INSTALL_COMMAND unset; 1 of 2 allowed installs). Tree resolves a single hoisted `uuid@11.1.1`.
- Final `npm audit` (run once): `uuid advisories: NONE`; total vulns 25 → 22 — the remaining 22 are other packages (browserify, elliptic, standard, karma, …), out of scope for this job.
- Targeted tests for the uuid-consuming paths: `tests/test-oauth.js` + `tests/test-multipart.js` → 217/217 pass. Full suite left to the Verifier.