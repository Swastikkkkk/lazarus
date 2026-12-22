**no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication (RFC 2617/RFC 7616)**

Findings:
- `lib/helpers.js:31` is `crypto.createHash('md5')` inside the `md5()` helper. Its only consumer is `lib/auth.js` (`var md5 = helpers.md5`), used in the `digest()` method to compute HA1, HA2 and the Digest `response` value — the hash the HTTP Digest access-authentication protocol mandates for its MD5/MD5-sess algorithms.
- `tests/test-digest-auth.js` asserts the exact MD5-based Digest headers against servers advertising `algorithm=MD5` / `MD5-sess`; swapping the hash would break protocol conformance and the tests for any input.
- Per the job's guardrails (MD5 in HTTP Digest authentication is named as untouchable), I left the code as it is. No files were changed; the worktree is clean on `lazarus/job-J07` for the Surgeon to commit and the Verifier to run.