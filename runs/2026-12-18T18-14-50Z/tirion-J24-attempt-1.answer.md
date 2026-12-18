Job J24 complete. Summary:

**Change** (only file modified): `package.json` — `karma-browserify` `^5.0.1` → `^8.1.0` (latest). No lockfile existed in the repo; npm generated one during install, but it's gitignored, so `git status` shows only ` M package.json`.

**Install** (2 of max 2 used): `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so plain `npm install` first — it failed with ERESOLVE from a pre-existing conflict (`karma-tap@3` declares peer karma 1.x/2.x vs. the tree's karma 6.4.4; unrelated to this bump). Retried with `--legacy-peer-deps` per the repo's established convention — succeeded.

**Done condition**: `npm outdated` no longer lists karma-browserify; `npm ls karma-browserify` confirms `karma-browserify@8.1.0`. (Other outdated entries are out-of-scope packages within their declared ranges.)

**Audit** (run once, at the end): 42 vulnerabilities, all in pre-existing legacy chains (taper→tap→uglify-js, codecov→teeny-request→uuid, etc.). The bump adds no new packages to the tree — karma-browserify 8.1.0 has the identical 6-package dependency set as 5.3.0 — so it cannot introduce new audit findings.

**Not run / notes**:
- No test files run: the change is a devDependency version bump with no covering unit test, and the browser suite is unrunnable in this environment regardless (`phantomjs-prebuilt` is overridden to `caseless@0.12.0`, so no PhantomJS binary exists) — it's part of the full suite the Verifier runs.
- `watchify` remains uninstalled, exactly as before the bump (it was always an unmet peer dep; `--legacy-peer-deps` doesn't auto-install peers).
- Updated the workspace memory that attributed the install conflict to karma-browserify's old `<17` browserify cap — that conflict is gone; the remaining cause is karma-tap's peer cap.

Work is left uncommitted on `lazarus/job-J24` for the Surgeon.