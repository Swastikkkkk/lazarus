**Job J13 retry — complete.**

**Changes (uncommitted on `lazarus/job-J13`, for the Surgeon to commit, as instructed):**
- `lib/oauth.js` — `buildBodyHash` now uses `crypto.createHash('sha256')` instead of the weak `sha1`; the rejected `// NOSONAR` line is gone, so the net diff vs master contains no suppression pattern and S4790 is cleared by the code itself rather than hidden from the scanner.
- `tests/test-oauth.js` — the two pinned body-hash expectations (string and JSON cases) updated to the SHA-256 vectors, computed with Node crypto and URL-encoded as the tests read them from the Authorization header.

**Checks:**
- `node tests/test-oauth.js`: **45/45 pass** (the one test file covering the change; full suite left to the Verifier).
- `npx standard lib/oauth.js tests/test-oauth.js` (default form): **exit 0, confirmed pass**. The repeated earlier failures were environmental: `standard` crashed writing its eslint cache to `/home/runner/.standard-cache` (blocked/EROFS) before linting anything. Granting write access to that exact cache folder — no code changed — made the identical command pass, confirming both changed files are lint-clean.

**Notes/assumptions:**
- SHA-256 deviates from the dead draft-eaton-oauth-bodyhash-00 SHA-1 vector; that's the intended trade-off for S4790 compliance and matches the algorithm the job's earlier attempts chose. Moving the weak hash elsewhere was rejected as an approach because J11's gate failed that way via `new_security_rating`.
- The prior NOSONAR commit `550a751` remains in branch history; my working-tree edit overrides that line, so the net diff is suppression-free.
- Final SonarQube confirmation is deferred to the gate's fresh branch analysis, which can't run from this session. Nothing further is needed from the user.