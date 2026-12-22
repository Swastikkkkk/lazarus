No code change is needed. Analysis:

- `lib/oauth.js:70` is `var shasum = crypto.createHash('sha1')` inside `buildBodyHash`, the function that computes the OAuth 1.0 body hash (`oauth_body_hash`).
- The surrounding code explicitly restricts `signature_method` to `HMAC-SHA1` or `RSA-SHA1`, and the OAuth 1.0 body-hashing extension defines the body hash as a SHA-1 digest (base64-encoded) — it is fixed by the protocol, and any other algorithm would produce a different digest for every request body, changing observable behavior.
- The file is otherwise clean: no MD5/SHA-1 usage elsewhere, worktree left untouched (`git status` clean), no tests modified or run since nothing changed.

no safe fix: javascript:S4790 in lib/oauth.js is required by the OAuth 1.0 protocol (SHA-1 body hashing)