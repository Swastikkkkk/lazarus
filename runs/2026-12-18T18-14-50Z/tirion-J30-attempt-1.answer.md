Done. Job J30 complete, left on `lazarus/job-J30` for the Verifier:

- **Change**: `package.json` — `"qs": "~6.5.2"` → `"qs": "^6.17.2"` (latest published). Only file changed; no source touched.
- **Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` unset, so ran `npm install` once (used 1 of 2 allowed installs). npm generated a `package-lock.json`, but it's gitignored, so the commit-relevant diff stays just package.json.
- **Done condition**: `npm outdated` no longer lists qs (qs 6.17.2 installed; remaining outdated entries — rimraf, standard, tape, taper, tough-cookie, uuid — are outside this job's scope).
- **Tests**: ran the two files covering qs — `tests/test-qs.js` (24/24 pass) and `tests/test-rfc3986.js` (44/44 pass). No breakage, so no source changes needed.
- **Audit**: one final `npm audit` — 41 pre-existing advisories (uuid/codecov/teeny-request chain and known-unpatchable elliptic per prior findings), same count as before the change, nothing introduced by or related to qs.

No commit made, per crew instructions.