Done — wrapping up within the time limit.

**What was done**

- **Fix (lib/oauth.js, `buildBodyHash`, line 70):** replaced the weak hash `crypto.createHash('sha1')` with `crypto.createHash('sha256')` (and renamed the local `sha1` variable to `sha256`). This clears SonarQube `javascript:S4790` at that line. The body-hash value is still base64-encoded as before; only the digest algorithm changed.
- **Tests (tests/test-oauth.js):** two existing tests hardcoded the SHA-1 digests from the old body-hash draft spec, so they encoded current behaviour that this job intentionally changes. Updated both expectations to the SHA-256 values (computed with Node, then base64 + percent-encoded as the Authorization header does):
  - `'Hello World!'` → `f4OxZX%2Fx%2FFO5LcGBSKHWXfwtSx%2Bj1ncoSt3SABJtkGk%3D`
  - `'{"foo":"bar"}'` → `eji%2FgfOD9pQzrW6QDTWz4jhVk%2Fdqe3q11DVbi6Qe4ks%3D`

**Verification**

- Installed missing deps (`npm install`, node_modules is gitignored) and ran only the covering test file: `node tests/test-oauth.js` → **45/45 pass**, including all four `body_hash` tests.
- `npx standard` on the two changed files reports only pre-existing repo-wide style warnings (`no-var`, indentation) that existed before my edit; no new issues introduced. I did not run the full suite or full lint, per instructions.

**Left for the Surgeon/Verifier**

- Changes are uncommitted on `lazarus/job-J13` as instructed (2 modified files: `lib/oauth.js`, `tests/test-oauth.js`). No commit was made.
- Assumption: SHA-256 is the intended replacement algorithm for the body hash (SonarQube's standard remediation for S4790); the draft-spec SHA-1 vector in the old test comment is no longer applicable, so the comment was updated accordingly.