Investigation complete. I traced the flagged line and every consumer of it; here is the grounded picture.

**The issue.** `lib/helpers.js:31` is the `md5` helper:

```js
function md5 (str) {
  return crypto.createHash('md5').update(str).digest('hex')
}
```

It is the only weak-hash site in the file, and it is exported (`exports.md5 = md5`).

**Who uses it.** The only in-library consumer is `lib/auth.js` (line 7, `var md5 = helpers.md5`), used inside `Auth.prototype.digest`. That method implements HTTP Digest access authentication exactly as RFC 2617 prescribes, including the `MD5-sess` variant:
- `HA1 = MD5(username:realm:password)`
- `HA2 = MD5(method:uri)`
- `response = MD5(HA1:nonce:[nc:cnonce:qop:]HA2)`

I confirmed there are no other consumers: `examples/` has no md5/createHash usage, and nothing else in `lib/`, `request.js`, or `index.js` calls `helpers.md5`. The digest-auth test (`tests/test-digest-auth.js`) computes MD5/MD5-sess server-side and pins that behavior, and it must not be edited.

**Why there is no safe fix.** MD5 is the hash mandated by the HTTP Digest authentication protocol (RFC 2617). The job rules explicitly forbid changing a protocol-required algorithm — naming "MD5 in HTTP Digest authentication" as an example — and also forbid changing what the code does for any input or adding any suppression comment. The only way to silence S4790 on this line would be to swap MD5 for a different hash, which would break Digest authentication against RFC 2617 servers and break the existing tests. There is no behavior-preserving fix, so per the job instructions I left the code as it is.

no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication (RFC 2617)

No code changes were made. The working tree is clean and left on `lazarus/job-J09` for the Verifier. (I ran no tests since nothing changed; the Verifier will run the suite.)