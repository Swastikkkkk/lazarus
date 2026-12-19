Job J03 complete. Summary:

**Change made** (only `package.json`, left uncommitted on `lazarus/job-J03`):
- Added `"glob": "15.0.9"` to the existing `overrides` block, following the repo's established pattern for transitive advisory fixes (alongside the ajv/js-yaml/trim-newlines pins).

**Why this shape:**
- The glob advisories (GHSA-qxr8-q827-836c `>=13.0.5 <=14.0.5`, GHSA-c6wh-w8c3-cv3g `<=14.0.5`) hit glob 7.2.3 (hoisted) and 13.0.7 (under nyc/test-exclude) — all transitive, reached via browserify/karma/nyc/test-exclude/eslint. No karma-tap bump can remove them: karma-tap's only dep is babel-polyfill, and its own audit advisory is via `karma`, not glob.
- Used the 3 allowed `npm view` lookups: karma-tap's versions (4.2.0 is already the newest 4.x, so the current spec `^4.2.0` is the newest-in-major — nothing to bump, and audit's suggested 1.0.4 is the older-major downgrade the job excludes), karma-tap@4.2.0's deps, and glob's latest (15.0.9 — already resolved safely under rimraf, and the first version above both advisory ranges; no 7.x/13.x version clears them).

**Verification:**
- `npm install` run once (LAZARUS_PATIENT_INSTALL_COMMAND unset; a preceding `npm install --package-lock-only` bootstrapped the lockfile, which is npm's own prerequisite for audit).
- Final `npm audit`: **no glob advisories** — no `glob` entry and no package vulnerable via glob. Overall count dropped 41 → 29; the remaining 29 are other advisories outside this job's scope.
- `git status`: only `package.json` modified (the generated package-lock.json is gitignored; no source/test files touched, no tests run — the done condition is audit-based and the Verifier runs the suite).