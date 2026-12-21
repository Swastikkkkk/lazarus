Done — no code change was the correct outcome for this job. Evidence:

- The flagged `javascript:S4790 line 70` in `lib/oauth.js` is `crypto.createHash('sha1')` inside `OAuth.prototype.buildBodyHash`. That SHA-1 output is base64-encoded into the `oauth_body_hash` OAuth parameter (line 123), i.e. the wire value sent to the server.
- This is exactly the algorithm fixed by the published OAuth 1.0 body-hash extension, draft-eaton-oauth-bodyhash-00: the existing test `tests/test-oauth.js` ("body_hash automatically built for string") asserts `Lve95gjOVATpfV8EL5X4nxwjKHE%3D`, citing that draft as its source, and I verified `SHA-1("Hello World!")` base64 = `Lve95gjOVATpfV8EL5X4nxwjKHE=`. Changing the digest to SHA-256 would alter the protocol value for every input and break that untouched test.
- The remaining ways to silence S4790 — changing the hash or adding a suppression comment (NOSONAR/eslint-disable) — are both forbidden here.
- `lib/oauth.js` contains no other weak-hash use; the worktree is clean (HEAD `581c107`), so there is nothing to commit and no tests needed re-running.

no safe fix: javascript:S4790 in lib/oauth.js is required by OAuth 1.0 body hash (draft-eaton-oauth-bodyhash-00)