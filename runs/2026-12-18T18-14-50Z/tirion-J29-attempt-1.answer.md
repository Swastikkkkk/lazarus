Done. Job J29 is complete and the work is left uncommitted on `lazarus/job-J29` for the Surgeon.

## What changed
- **`package.json`** (only tracked change): `"nyc": "^14.1.1"` → `"nyc": "^18.0.0"` (latest nyc is 18.0.0).

## Verification
- **Done condition met:** `npm outdated` no longer lists nyc (confirmed post-install). `nyc@18.0.0` is installed (`npm ls nyc` → `` `-- nyc@18.0.0 ``).
- **Install:** `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I used plain `npm install` — one real install (added 812 packages, no ERESOLVE). A prior `--dry-run` was recon only.
- **Functional check:** ran nyc 18 to instrument and execute code (`node -e` requiring the lib) — exit 0, coverage table produced. No patient test files were run; nyc isn't in the `npm test` path (lint + taper + karma) anyway, and the Verifier runs the suite.
- **npm audit (once, at the end):** 41 vulnerabilities (4 low / 24 moderate / 6 high / 7 critical) — identical to the count the install reported, so the bump changed nothing material. The nyc-related entries are *transitive* `glob`/`minimatch`/`test-exclude` advisories (moderate) that already permeate the whole tree (browserify, karma, standard, tape); the only suggested fix is `npm audit fix --force` → `standard@17.1.2`, a breaking change out of scope here.

## Assumptions / notes
- No `package-lock.json` existed; npm created one locally but it's git-ignored, so `git status` shows only ` M package.json`.
- Remaining `npm outdated` entries (qs, rimraf, standard, tape, taper, tough-cookie, uuid) are pre-existing version-range constraints, untouched — outside this job's scope.
- I corrected a stale workspace memory that claimed `npm install` here requires `--legacy-peer-deps`; the current `overrides` block + karma-tap 4.x resolve cleanly without it.

No source files touched, no commits made, nothing committed from node_modules/coverage/.nyc_output, and no files created in the repo root.