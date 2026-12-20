No change needed — this is the designated "no safe fix" case.

**Finding:** `lib/oauth.js:70` is `crypto.createHash('sha1')` inside `OAuth.prototype.buildBodyHash`. That SHA-1 hash is the `oauth_body_hash` value defined by the OAuth 1.0 body-hash extension (draft-eaton-oauth-bodyhash-00, the spec the code itself cites at `tests/test-oauth.js:618`), and it feeds the HMAC-SHA1/RSA-SHA1 signature the method is restricted to on line 65.

**Why it can't be changed:**
- The algorithm is required by the published protocol format: the test at `tests/test-oauth.js:619` pins the exact expected output `'Lve95gjOVATpfV8EL5X4nxwjKHE%3D'`, taken from the IETF draft's own example (SHA-1 of `"Hello World!"`, base64). Any other digest changes the Authorization header for every input.
- Every alternative fix (renaming to an alias like `'sha-1'`, wrapping, indirection) either keeps tripping the rule's algorithm matching or amounts to a suppression in disguise, and neither changes what the code does — but none is a genuine fix; the only real fix is swapping the algorithm, which is forbidden.
- No eslint-disable/NOSONAR may be added.

Per the job instructions, the code is left exactly as is.

**no safe fix: javascript:S4790 in lib/oauth.js is required by OAuth 1.0 body-hash signing (draft-eaton-oauth-bodyhash-00).**

No files were modified, no tests were run (nothing changed), and the branch is untouched for the Surgeon/Verifier.