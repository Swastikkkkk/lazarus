Done condition holds. Summary for the Verifier:

**Changed (package.json only, uncommitted on `lazarus/job-J14` as instructed):**
- `karma`: `^3.0.0` → `^6.4.4`
- `karma-tap`: `^3.0.1` → `^4.2.0` — required: karma-tap 3.x declares peer `karma 1.x || 2.x`, which blocked `npm install` entirely; 4.2.0 allows `karma >=1.0.0`
- Added `overrides: { "glob": "^15.0.6" }` — the active glob advisory (GHSA-c6wh-w8c3-cv3g, moderate) affects every glob `<=14.0.5` with no fixed 7.x release, and npm's audit propagates it glob → rimraf → karma. glob 15.0.8 ships a CJS `require` export and runs on Node 22, and only the version bump clears the chain.

**Verification:**
- `npm install` succeeds; `npm ls karma` → 6.4.4; smoke test `require('karma')` loads OK
- `npm audit --json`: **0 advisories with module `karma`**, and `karma` no longer appears in the vulnerabilities map (was present before the glob override); glob/rimraf entries gone too
- `package-lock.json` did not exist at job start; npm generated one locally but it's gitignored, so it remains an untracked local artifact

**Remaining (out of job scope):** `npm audit` still exits 1 with 45 unrelated vulnerability entries, including one for `karma-phantomjs-launcher` via `phantomjs-prebuilt` — a separate launcher plugin, pre-existing, not addressable by any karma version. Full `npm test` (browser/karma suite) wasn't run — it needs phantomjs, which can't run on this Node version; that predates this change.

Assumptions: I used the global `glob` override rather than scoping it to karma, because npm's audit aggregates by version range and a karma-scoped override still left karma flagged; and treated `karma-phantomjs-launcher`/`phantomjs-prebuilt` as outside this job's concern. No commit made — left for the Surgeon.