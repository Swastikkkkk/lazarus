**Outcome: no code change needed — no safe fix for the flagged issue.**

- The only S4790 site, `lib/oauth.js:70`, is `crypto.createHash('sha1')` inside `OAuth.prototype.buildBodyHash`. That SHA-1 hex digest (base64-encoded) is the OAuth 1.0 **body hash** value: it feeds `oauth_body_hash` into the signature base string and is part of the OAuth 1.0 body-hash signing spec, used for interop with `oauth-sign`'s HMAC-SHA1/RSA-SHA1 signature methods (the guard on lines 65–68 restricts exactly those methods).
- Any alternative (different hash, different encoding, restructuring to hide the call) changes the signed output for any request using `body_hash`, violating the "same behavior for any input" requirement; suppression comments are forbidden. No other weak-hash call exists in the file.
- The worktree is clean (`git status` empty), no tests were touched, and no test run was needed since nothing changed.

no safe fix: javascript:S4790 in lib/oauth.js is required by OAuth 1.0 (body hash signing)