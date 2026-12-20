**No safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication.**

Findings:
- The flagged line is `lib/helpers.js:31` — `crypto.createHash('md5').update(str).digest('hex')` inside the exported `md5` helper.
- Its only consumer is `lib/auth.js`, which implements HTTP Digest auth per RFC 2617: `HA1 = MD5(username:realm:password)`, `HA2 = MD5(method:path)`, the digest-response computation, and the `MD5-sess` variant (lib/auth.js:82–97). `tests/test-digest-auth.js` pins this behavior against a server that recomputes MD5-based responses.
- The only ways to clear S4790 here are to change the hash algorithm or suppress the rule. Both are forbidden: replacing MD5 would change the output for every input and break Digest auth against servers requiring MD5, and suppression comments are not allowed. So per the job's protocol-algorithm rule, the code is left as it is.

No files were changed; the worktree on `lazarus/job-J09` is clean for the Verifier. I saved this determination to workspace memory alongside the existing OAuth SHA-1 note.