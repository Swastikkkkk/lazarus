No code change is warranted for this job. Evidence:

- The flagged code is `lib/helpers.js` line 31: `crypto.createHash('md5').update(str).digest('hex')` inside the exported `md5` helper.
- Its only consumer is `lib/auth.js` (`var md5 = helpers.md5`), used in the HTTP Digest authentication flow: `HA1=MD5(username:realm:password)`, `MD5-sess` (`md5-sess` algorithm check at line 83), HA2, and the final digest response — the standard RFC 2617 digest computation, which is also verified against a digest server in `tests/test-digest-auth.js`.
- Replacing MD5 with a stronger hash would change the computed digest for every input and break the Digest auth protocol (and the existing tests), so the job's own constraint — never change an algorithm a protocol requires, and never alter behavior for any input — rules out any algorithm change. Suppressing the rule (eslint-disable/NOSONAR) is also forbidden.

No safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication (RFC 2617 MD5 / MD5-sess digest response computation in lib/auth.js).

I left the branch untouched; nothing was changed or committed.