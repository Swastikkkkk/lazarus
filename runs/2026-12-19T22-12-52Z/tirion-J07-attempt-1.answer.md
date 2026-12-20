Job J07 complete. Summary:

**Change** (only file touched): `package.json` line 77 — `"tape": "^4.6.0"` → `"tape": "^5.11.0"` (latest tape). No source or test files modified; no lockfile existed to update (npm generated one, but it's gitignored here).

**Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so one plain `npm install` (812 packages, exit 0). That was the only install.

**Done condition verified**: `npm outdated` no longer lists tape — it now shows only `standard` (9.0.2 vs 17.1.2) and `taper` (0.4.0 vs 0.5.0), both outside this job's scope. Installed tape confirmed at 5.11.0.

**Sanity check for the major bump (4→5)**: ran two hermetic test files, `tests/test-isUrl.js` (17 pass) and `tests/test-emptyBody.js` (9 pass), both exit 0. Full suite left for the Verifier.

**npm audit** (run once, at the end): reports 41 pre-existing vulnerabilities in this legacy tree (uuid via codecov/teeny-request, etc.), unrelated to tape and not addressed — the job scope is the tape dependency only.

Work is left uncommitted on `lazarus/job-J07` for the Surgeon; `git status` shows only ` M package.json`.