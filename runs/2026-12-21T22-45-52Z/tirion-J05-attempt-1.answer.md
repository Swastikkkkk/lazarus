**No safe fix: javascript:S4790 in lib/oauth.js is required by the OAuth 1.0 Request Body Hash extension.**

Findings:

- The only S4790 hit in `lib/oauth.js` is line 70, `crypto.createHash('sha1')` in `buildBodyHash`. It is the sole hashing call in the file.
- Its output becomes the `oauth_body_hash` parameter sent on the wire (`onRequest` L125 → `buildParams` → Authorization header). The OAuth body-hash extension (draft-eaton-oauth-bodyhash, linked from `README.md` L464 and cited in the test at `tests/test-oauth.js` L618) defines `oauth_body_hash` as the **base64-encoded SHA-1 of the request body**; servers verify by recomputing SHA-1, so any other algorithm breaks protocol conformance.
- The surrounding guard (L65) restricts signing to `HMAC-SHA1`/`RSA-SHA1`, confirming this is the SHA-1-based OAuth 1.0 protocol path.
- Existing tests pin the SHA-1-derived values (`Lve95gjOVATpfV8EL5X4nxwjKHE=` for body `Hello World!`, `pedE0BZFQNM7HX6mFsKPL6l+dUo=` for `{"foo":"bar"}`), and I may not change test expected values.
- The only conceivable "fix" would be swapping in a stronger hash (changing the wire format and behavior) or hiding/obfuscating the algorithm name from the scanner — both forbidden. No suppression comments were added.

No files were modified (`git status` clean); no tests were run since nothing changed. The worktree is left on `lazarus/job-J05` for the Verifier.