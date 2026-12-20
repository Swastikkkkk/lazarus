Job J04 complete. The change is minimal and left uncommitted on `lazarus/job-J04` for the Surgeon:

**Change (only `package.json`, +2/−3):**
- `test-ci` script: `taper tests/test-*.js` → `tape tests/test-*.js` — `tape` was already a devDependency (`^4.6.0`), already used by `test-cov`, and every test file requires `tape` directly; `taper` was only a reporter wrapper.
- Removed `"taper": "0.4.0"` from devDependencies. No runtime dependency touched.
- No `package-lock.json` exists (it's gitignored), so nothing to update there.

**Verification:**
- `npm install` run once (LAZARUS_PATIENT_INSTALL_COMMAND unset): 735 packages; `node_modules/taper` and `node_modules/uglify-js` are both gone.
- Ran two representative test files via the new runner (`tape tests/test-basic-auth.js tests/test-defaults.js`): 95/95 assertions pass. Full suite left to the Verifier.
- `npm audit` run once at the end: **zero uglify-js advisories** — the done condition holds. (Audit still reports 26 unrelated vulns: 4 low, 21 moderate, 1 high — none involve uglify-js or taper, and fixing them is out of this job's scope.)

**Assumptions noted:** `CONTRIBUTING.md` still documents `node_modules/.bin/taper` for single-file runs; I left docs untouched per the job's "change only what this job needs" constraint — flagging it in case the Surgeon wants a follow-up. Also, `npm run test` includes a `lint` step, which I did not run per instructions.