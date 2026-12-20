Verification complete. The evidence is conclusive:

**Finding:** `lib/oauth.js:70` (`crypto.createHash('sha1')` in `buildBodyHash`) is the OAuth 1.0 body hash required by the `draft-eaton-oauth-bodyhash` spec:

- The code only permits body-hash signing with `HMAC-SHA1`/`RSA-SHA1` (lib/oauth.js:65), and the hash is folded into the OAuth signature — it is protocol-visible output.
- `tests/test-oauth.js:619,636` pin the exact outputs `Lve95gjOVATpfV8EL5X4nxwjKHE=` / `pedE0BZFQNM7HX6mFsKPL6l+dUo=`, with a comment citing `draft-eaton-oauth-bodyhash-00.html#anchor15`. I confirmed by direct computation that these are precisely the base64 SHA-1 digests of the test bodies; SHA-256 yields entirely different values.
- This is the only weak-hash site in lib/oauth.js, so it is the only issue listed.

Every available resolution violates an explicit constraint: changing SHA-1→SHA-256 changes the protocol value and breaks the pinned tests (which I may not edit); `NOSONAR`/eslint-disable suppressions are forbidden; obscuring the algorithm from static analysis would be scanner evasion, not a fix. The job instructions' own example names "SHA-1 in OAuth 1.0 body hashes" as protocol-required.

The worktree is left untouched (clean `git status`, nothing committed) for the Verifier. Regarding the retry's "no_change" failure: after full verification, no-change **is** the only compliant terminal state for this job — the previous attempt reached the right outcome but without the documented proof; this retry establishes it.

**no safe fix: javascript:S4790 in lib/oauth.js is required by OAuth 1.0** (body hash per draft-eaton-oauth-bodyhash; SHA-1 is mandated by the protocol and pinned by existing tests).