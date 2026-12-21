Job J03 complete. Summary:

**Change made** (only file touched: `package.json`)
- `devDependencies.tape`: `^4.6.0` → `^5.11.0` (registry `latest` dist-tag is 5.11.0; `v4.x-latest` was 4.17.0, but the job names "latest version").

**Install**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so ran plain `npm install` once → 742 packages added, tape@5.11.0 resolved.
- Note: no `package-lock.json` existed before; `npm install` generated one at the repo root. It is listed in the repo's own `.gitignore`, so it will never be committed — flagging it here per the "no files in repo root" rule in case you want it removed before committing.

**Done condition verified**
- `npm outdated` now outputs nothing at all (exit 0) — tape is no longer listed; `npm ls tape` shows `tape@5.11.0`.

**Testing**
- Ran only one test file as a smoke check of the new runner: `npx tape tests/test-basic-auth.js` → 39/39 pass. Full suite left to the Verifier; no source or test files were modified.

**Audit** (run once at the end)
- `npm audit`: 25 vulnerabilities (4 low, 21 moderate), e.g. under `node_modules/codecov` — pre-existing findings in other dependencies, unrelated to tape, and out of scope for this job.

Work is left uncommitted on `lazarus/job-J03` for the Surgeon; `git status` shows only ` M package.json`.