Job J28 complete. Summary:

**Change** (the only edit on the branch): `package.json` — `"mime-types": "~2.1.19"` → `"^3.0.2"` (latest is 3.0.2). No package-lock.json existed (it's gitignored anyway), so nothing else to update. No source files touched — the code only uses `mime.lookup()`, which is unchanged in 3.x, and mime-types 3.0.2 is plain CommonJS with `engines: node >=18` (worktree runs Node v22.24.0).

**Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I used `npm install --legacy-peer-deps` — the flag this repo requires per recorded project memory (plain `npm install` hits ERESOLVE from karma-tap's peer cap). Ran once; 783 packages installed cleanly.

**Done condition**: `npm outdated` no longer lists mime-types (direct dep now 3.0.2). Remaining outdated rows (qs, uuid, tough-cookie, dev tooling, etc.) are other deps outside this job's scope.

**Tests** (only the two files that exercise mime-types):
- `tests/test-form.js` — fully passing.
- `tests/test-form-data.js` — 43/45; the 2 failures (`not ok 44/45`: statusCode/body in the multipart & basic-auth cases → 400) match the documented pre-existing baseline exactly, so no regression from the bump. All `mime.lookup` content-type assertions pass.

**Final `npm audit`** (run once, as instructed): reports 41 vulnerabilities — the pre-existing transitive dev-dependency advisories (e.g. codecov → teeny-request chain); none introduced by this change, and several are known-unpatched per project memory. Left as-is for the dependency-concern follow-ups.

Branch state: `M package.json` only, uncommitted for the Surgeon.