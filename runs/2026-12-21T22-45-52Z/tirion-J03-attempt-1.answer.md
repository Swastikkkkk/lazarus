Job J03 complete. Summary:

**Change** — `package.json` only: `uuid` `11.1.1` → `14.0.3` (latest) in both `dependencies` and `overrides`. The `overrides` entry had to move too, since it would otherwise force the old version back. Kept the repo's exact-pin style. No `package-lock.json` existed; `npm install` generated one but it's gitignored.

**Verification**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so installed with `npm install` (1 of the 2 allowed installs; exit 0).
- Done condition holds: `npm outdated` no longer lists uuid — only `tape` (a devDependency, out of scope) remains.
- `require('uuid').v4` — the pattern used by `lib/auth.js`, `lib/multipart.js`, `lib/oauth.js` — works on Node 22.24 (uuid 14 is ESM-only; require-of-ESM is supported here). No source files touched.
- Covering tests: `tests/test-digest-auth.js` + `tests/test-oauth.js` → 60/60 pass.
- `npm audit` run once at the end: 8 vulnerabilities (4 low, 4 moderate), all pre-existing in the dev-tooling chain (nyc → test-exclude → minimatch/glob); none uuid-related, and clearing them would require a breaking nyc downgrade — left alone per the job's scope limits.

Work is left uncommitted on `lazarus/job-J03` for the Surgeon/Verifier. Assumption: the exact pin `14.0.3` was chosen over `^14.0.3` to match the existing pinning convention and keep `npm outdated` from flagging future patch drift.