Job J31 complete. Summary:

**Change:** `package.json` — `"rimraf": "^2.2.8"` → `"rimraf": "^6.1.5"` (latest on the registry; caret range matches the file's existing style). Only tracked file modified.

**Install:** `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so plain `npm install` (1 of the allowed 2). npm generated a `package-lock.json`, which is gitignored (`.gitignore:5`) so it won't enter the commit — kept in place since npm recreates it on every install.

**Done condition:** `npm outdated` no longer lists rimraf (remaining entries — standard, tape, taper, tough-cookie, uuid — are other deps, out of scope for this job).

**Test coverage:** rimraf is used only in `tests/test-unix.js` (`rimraf.sync(socket)`). rimraf 6's CJS entry still exports `.sync`, so no source change was needed — the test passes 6/6 on rimraf 6.1.5.

**Audit (run once, at end):** 41 vulnerabilities (4 low, 24 moderate, 6 high, 7 critical), all in the pre-existing codecov→teeny-request→uuid chain; none related to rimraf and none fixable without breaking changes. Unchanged by this bump.

Work is left uncommitted on `lazarus/job-J31` for the Verifier.