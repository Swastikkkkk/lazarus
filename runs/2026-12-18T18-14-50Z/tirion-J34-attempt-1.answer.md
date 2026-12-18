Done. Job J34 complete:

**Change:** `package.json` — `"tough-cookie": "~2.5.0"` → `"tough-cookie": "^6.1.1"` (latest is 6.1.1; requires Node ≥16, environment is Node 22). No `package-lock.json` existed; the one `npm install` generated is gitignored. No source files touched.

**Verification:**
- Installed once via plain `npm install` (`LAZARUS_PATIENT_INSTALL_COMMAND` unset).
- 6.1.1 keeps the sync API surface `lib/cookies.js` relies on (`setCookieSync`, `getCookieStringSync`, `getCookiesSync`, `Cookie.parse` with `loose`, `looseMode` jar option, `ignoreError`) — the async non-Sync methods now return Promises, but request only calls through the `*Sync` paths.
- `tests/test-cookies.js`: 25/25 pass.
- Done condition: `npm outdated` no longer lists tough-cookie (remaining entries — standard, tape, taper, uuid — are outside this job's scope).
- Final `npm audit` (run once): 41 pre-existing vulnerabilities remain, unrelated to this bump (several, e.g. elliptic, have no patched release per prior findings).

Worktree left clean on `lazarus/job-J34` with only `package.json` modified, for the Surgeon to commit and the Verifier to run the full suite.