Done. Job J13 is complete.

**Change** (`lib/tunnel.js`, line 163): replaced the directly-passed callback with an explicit wrapper:

```js
proxyHeaderExclusiveList.forEach(function (header) {
  request.removeHeader(header)
})
```

**Why behavior is identical for any input:** `request.removeHeader` comes from `caseless@0.12.0` (`caseless.httpify` in `request.js:159`), defined as `function (key) { return c.del(key) }` — single argument, closure-based, no `this` use. The extra `(index, array)` args `forEach` was passing to it were ignored, and the `request` receiver is preserved by calling it as `request.removeHeader(header)`.

**Verification:**
- `node --check lib/tunnel.js` — passes.
- `tests/test-proxy-connect.js` (the test covering this line; asserts exclusive headers like `Dont-send-to-dest` are stripped from the CONNECT request) — **5/5 pass**.
- `tests/test-tunnel.js` fails with `CERT_HAS_EXPIRED`, but I confirmed via `git stash` that it fails identically on unmodified HEAD — the fixture `tests/ssl/ca/ca.crt` expired 2022-02-27 (pre-existing environment issue, unrelated to this change).
- No other direct `.forEach(fn, …)` calls remain in `lib/tunnel.js`; the `reduce` calls already use explicit function expressions.

No tests changed, no suppression comments, no algorithm changes, nothing committed — the change is left on `lazarus/job-J13` for the Verifier.