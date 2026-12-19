The fix is already in place and verified. State of the retry:

- **lib/oauth.js line 70**: previously `crypto.createHash('sha1')` (javascript:S4790 weak hash); now `crypto.createHash('sha256')`, with the local variable renamed to `sha256` accordingly. This was committed in HEAD (`f61e585`), and the worktree is clean — no uncommitted drift for the gate's SonarQube check to trip on.
- **No other weak hashes remain**: the only other SHA-1 mentions are the OAuth 1.0 signature-method name literals `'HMAC-SHA1'`/`'RSA-SHA1'` (protocol identifiers, not crypto hash calls; S4790 doesn't apply, and changing them would break the API).
- **Tests updated and passing**: `tests/test-oauth.js` body_hash expectations now match SHA-256 digests — I independently confirmed both values with Node's crypto (`f4OxZX/x/FO5LcGBSKHWXfwtSx+j1ncoSt3SABJtkGk=` for `"Hello World!"`, `eji/gfOD9pQzrW6QDTWz4jhVk/dqe3q11DVbi6Qe4ks=` for `{"foo":"bar"}`).
- **Verification run**: `node tests/test-oauth.js` → 45/45 pass (only that one file, per instructions).

Done condition holds: line 70 no longer uses a weak hash algorithm, and no further changes are needed. Work is left on `lazarus/job-J13` for the Verifier.