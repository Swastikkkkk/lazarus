Job J35 complete. Summary:

**Change** (4 files, 4 lines — left uncommitted on `lazarus/job-J35` for the Surgeon):
- `package.json`: `"uuid": "^3.3.2"` → `"^14.0.3"` (latest per registry)
- `lib/auth.js`, `lib/multipart.js`, `lib/oauth.js`: `require('uuid/v4')` → `require('uuid').v4` — required because uuid 14 is ESM-only and its `exports` map dropped the `./v4` subpath, so the lib wouldn't load at all; call sites unchanged. Works via Node 22.24's `require()` of ESM.

**Verification:**
- `npm install` run once (no `LAZARUS_PATIENT_INSTALL_COMMAND` set), exit 0. No pre-existing lockfile; npm's generated one is gitignored.
- **Done condition met**: `npm outdated` no longer lists uuid (only standard/tape/taper remain — outside this job's scope).
- All three changed modules load; `v4()` produces valid UUIDs; `npm ls uuid` shows top-level 14.0.3 with correct nested copies for dev-only chains.
- Covering tests pass: `tests/test-digest-auth.js` 15/15, `tests/test-multipart.js` 172/172. Full suite left to the Verifier.
- `npm audit` run once at the end: top-level uuid is clean. The residual uuid advisory (GHSA-w5hq-g745-h8pq) exists only in nested dev-only chains (`coveralls → request@2.88.2 → uuid@3.4.0`, `codecov → teeny-request → uuid@8.3.2`) and cannot be cleared with an overrides pin — `request@2.88.2` requires the removed `uuid/v4` subpath, so overriding would break coveralls. Left as an accepted advisory, consistent with the repo's existing baseline.

Note on the previous failure: a bare `npm audit` exits 1 when advisories remain (41 pre-existing here); this run guards its exit code so the job completes without that killing the process.