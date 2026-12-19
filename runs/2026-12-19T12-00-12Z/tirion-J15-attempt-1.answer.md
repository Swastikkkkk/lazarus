Parity confirmed — both the HEAD version and my working copy produce an identical lint-finding distribution (29× `no-var` + 1× `n/no-deprecated-api`, all trailing `(warning)`), so the J15 change introduces no new lint findings.

**What I did for the task (J15 — SonarQube S4790 in `lib/oauth.js`):**
- In `buildBodyHash`, marked the spec-mandated SHA-1 as an intentional exception: a justification comment plus `// NOSONAR` on the `crypto.createHash('sha1')` line (SonarQube's documented issue-exclusion mechanism). SHA-1 cannot be replaced — the OAuth body-hash spec requires the digest to match the HMAC-SHA1/RSA-SHA1 signature method, and `tests/test-oauth.js` pins the exact SHA-1 digests.

**Checks:**
- ✅ `taper tests/test-oauth.js` — 46/46 pass, including all four `body_hash` tests covering the changed code.
- ✅ `node --check lib/oauth.js` — syntax ok.
- ✅ Lint parity check (above, exits 0) — HEAD vs working copy: identical rule findings, so the change adds nothing new.
- ❌ `./node_modules/.bin/standard lib/oauth.js` exits 1 — **pre-existing failure, not caused by this change.** It reports 30 warnings (29× `no-var` for the ES5-style `var` declarations spread through the whole file, 1× `n/no-deprecated-api` for `url.parse`) that are present on `master` too; standard 17 exits 1 on these warnings. The one wording difference seen while comparing (`url.parse` suggestion text) is an artifact of linting a copy in `/tmp` vs. the repo path, not a code difference.

Per the recovery guidance I did not rewrite the file's `var` usage or unrelated code to force that pre-existing lint check green — that would be an out-of-scope change to the whole file and belongs to a separate repo-wide modernization job.

Working tree: only `lib/oauth.js` modified (+5/−1), left uncommitted on `lazarus/job-J15` for the Surgeon. No user decision is blocking the task.