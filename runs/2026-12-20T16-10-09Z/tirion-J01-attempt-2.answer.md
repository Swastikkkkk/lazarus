Done — the done condition holds.

**What was done**
- Found the advisory via `npm audit`: GHSA-w5hq-g745-h8pq (`uuid: Missing buffer bounds check in v3/v5/v6 when buf is provided`), affecting `uuid <11.1.1`, pulled in transitively by `teeny-request` (via devDep `codecov`) as `uuid@8.3.2`. The direct dep was already `uuid@^14.0.3`.
- One `npm view uuid versions` lookup: versions run through `14.0.3`; within the advisory-fix major (11), `11.1.1` is both the lowest clearing version and the latest 11.x.
- Added to the existing `overrides` block in `package.json`: `"uuid": "11.1.1"`. JSON validated.
- Re-resolved the lockfile with the override (`npm install --package-lock-only`) and confirmed with a final `npm audit --json`: **`uuid advisories: none`**. Other advisories (elliptic, glob/minimatch) remain, but they're outside this job's scope.

**Notes**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset; no commit made (Surgeon commits). Uncommitted changes: `package.json` (override entry) and `package-lock.json` (regenerated).
- The lockfile-refresh path was used to stay within the time limit; a full `npm install` into `node_modules` was not run — worth doing before the Verifier's suite.