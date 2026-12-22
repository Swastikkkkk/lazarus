All the evidence is in. The call chain is:

- `lib/helpers.js:31` — `md5()` uses `crypto.createHash('md5')` (the S4790 hit).
- The only production caller is `lib/auth.js` (`var md5 = helpers.md5`), used exclusively in the HTTP Digest authentication flow: HA1/HA2/response computation for RFC 2617 `MD5` and `MD5-sess` challenges (the code comment cites RFC 2617, and the algorithm comes from the server's `WWW-Authenticate` challenge).
- `request.js`'s `md5:` field just forwards a `content-md5` header value; it never hashes. `hawk.js`/`oauth.js` use `createHash` with protocol-chosen/SHA-1 algorithms and aren't the flagged issue.

MD5 here is the algorithm HTTP Digest authentication (RFC 2617, carried by RFC 7616) mandates — the client must follow the server's challenge algorithm, and MD5 is the mandatory-to-implement one. The only ways to clear S4790 would be swapping to SHA-256 (breaks Digest auth against MD5-requiring servers, and changes behavior for every input) or a suppression comment (forbidden). No behavior-preserving, non-suppressing fix exists.

I left the code untouched and made no other changes:

**no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication (RFC 2617/7616)**