**J04 done.** The done condition holds: `npm audit` reports no advisories for minimist.

**Change** (only file modified, left uncommitted on `lazarus/job-J04` for the Surgeon):
- `package.json`: `"taper": "^0.5.0"` → `"taper": "0.4.0"` (exact pin, matching the convention J01 used for karma)

**Verification:**
- Installed with `npm install --legacy-peer-deps` (782 packages; `LAZARUS_PATIENT_INSTALL_COMMAND` was unset). One install attempt failed first with ERESOLVE — a **pre-existing** peer conflict from J01 (karma-tap@3.2.1 wants karma 1.x/2.x, but karma is pinned 6.4.4); `--legacy-peer-deps` is npm's documented resolution for it and is unrelated to taper. The Verifier will likely need the same flag to install.
- `npm audit` (run once, at the end): 49 vulnerabilities remain overall, but the full report contains **zero** mentions of minimist — every installed minimist is 1.2.8, clear of all advisories. Per the job instructions I did not chase the other listed packages (note: uglify-js still appears via `taper → tap@0.1.4 → … → burrito → uglify-js@1.1.1`, marked "No fix available" — outside this job's done condition).
- Smoke test since taper is the repo's test runner: `taper tests/test-baseUrl.js` → 63/63 pass, exit 0. Full suite left to the Verifier.
- No source files touched; `package-lock.json` was created by the install and is gitignored.