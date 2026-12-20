Confirmed: the worktree is clean and the finding cannot be fixed without violating the job's constraints. No code change was made.

**Evidence:**
- `lib/helpers.js:31` is `crypto.createHash('md5').update(str).digest('hex')` — flagged by javascript:S4790 (weak hash).
- The `md5` helper's only consumer is `Auth.prototype.digest` in `lib/auth.js`, which implements HTTP Digest Authentication. The code itself cites RFC 2617 §3 ("RFC 2617: handle both MD5 and MD5-sess algorithms"): HA1=MD5(username:realm:password), HA2=MD5(method:uri), response=MD5(HA1:nonce:...). MD5 *is* the algorithm the protocol specifies for these challenge types.
- Swapping in a stronger hash (e.g. SHA-256) would change the digest output for every input, break interop with RFC 2617/7616 servers negotiating `algorithm=MD5`/`MD5-sess`, and break `tests/test-digest-auth.js`, whose server verifies those exact MD5 computations. Suppression comments are forbidden by the job rules.

Per the job's explicit escape clause, the code is left as it is:

**no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest Authentication (RFC 2617/7616)**

No files were modified (`git status` is clean), no tests were run since nothing changed, and the branch is left untouched for the Surgeon/Verifier.