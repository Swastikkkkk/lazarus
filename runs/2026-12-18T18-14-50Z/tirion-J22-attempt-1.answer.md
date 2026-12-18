Job J22 complete. Summary:

**Change** (only file modified): `package.json` — `"http-signature": "~1.2.0"` → `"http-signature": "^1.4.0"` (latest is 1.4.0).

**Verification**
- Installed once with `npm install --legacy-peer-deps` (`LAZARUS_PATIENT_INSTALL_COMMAND` unset; the flag is needed in this tree due to the recorded browserify 17 / karma-browserify peer cap). `npm ls` confirms `http-signature@1.4.0` at top level.
- **Done condition met**: `npm outdated` no longer lists http-signature (remaining entries are out-of-scope dev/transitive deps like karma, qs, uuid).
- Covering test `tests/test-http-signature.js` passes 5/5 via taper — no source changes were needed. Full suite not run (left to the Verifier).
- `npm audit` run once at the end: 42 pre-existing vulnerabilities, none involving http-signature; the known unresolvable ones (e.g. elliptic) are outside this job's scope.

**Notes**
- No `package-lock.json` existed before; `npm install` generated one, but it's gitignored (`.gitignore:5`) so it won't be committed. My attempt to delete it was held by the permission policy (untracked-file deletion), so I left it in place — it's inert either way.
- Work left uncommitted on `lazarus/job-J22` for the Surgeon; nothing else touched.