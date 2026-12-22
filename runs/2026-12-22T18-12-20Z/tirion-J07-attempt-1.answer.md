No edits were needed, and the worktree is left untouched on `lazarus/job-J07`.

**Finding:** The flagged line 31 in `lib/helpers.js` is the `md5()` helper (`crypto.createHash('md5')`). Its only consumer in the codebase is `lib/auth.js`, which uses it exclusively to compute HTTP Digest authentication values — HA1 (`user:realm:pass`), the `MD5-sess` variant, HA2 (`method:path`), and the response digest (lines 82–97 of `lib/auth.js`). The existing test `tests/test-digest-auth.js` runs a Digest-auth server that verifies those exact MD5-based values.

**Why there is no safe fix:**
- Replacing MD5 with a stronger hash would change the computed digests for every input and break authentication against any server using the MD5/MD5-sess challenge algorithm — which RFC 7616 makes the default when the challenge omits `algorithm`. That violates both the protocol-preservation rule and the "no behavior change for any input" rule.
- Suppressing the finding (eslint-disable/NOSONAR) is explicitly forbidden, and there is no behavior-preserving code change that keeps `createHash('md5')` while satisfying S4790.

**Result:** Code left as is.

no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication (RFC 7616, MD5/MD5-sess challenge algorithms)

Nothing else remains; no tests were run since no files changed.