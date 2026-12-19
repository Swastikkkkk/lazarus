The fix is intact and the work is complete. Final status:

## What I did for the task

Fixed SonarQube javascript:S7727 at `lib/tunnel.js:163` — replaced the direct function pass with a wrapped callback:

```js
// before
proxyHeaderExclusiveList.forEach(request.removeHeader, request)

// after
proxyHeaderExclusiveList.forEach(function (header) {
  request.removeHeader(header)
})
```

Behavior-preserving (`removeHeader` still called as a method on `request`; only the ignored `index`/`array` args are no longer forwarded), and it matches the wrapped-callback style used in `lib/helpers.js`, `lib/multipart.js`, and `lib/har.js`.

## What the checks show

- **`node --check lib/tunnel.js`** — passes.
- **`tests/test-tunnel.js`** (the one file covering the change, via tape): TAP results are **identical to the unmodified baseline** — both runs hit the same pre-existing `CERT_HAS_EXPIRED` crash (expired test fixtures under Node 22), verified by stashing my change and re-running. My change alters no observable test behavior.
- **`standard lib/tunnel.js` — still fails, and this is not caused by my change.** The baseline (unmodified HEAD) fails with the identical output: only a 2-line shift of two pre-existing `no-var` warnings (lines 166/167 → 168/169, from my edit adding two lines). All reported issues (`no-var` across the file, `url.parse` deprecation at line 140, indentation at line 117) exist on untouched lines and predate this turn. Per the recovery guidance I did not modify unrelated code to make that check pass; the repo's `npm run lint` was already failing before this task.

The change is left uncommitted on `lazarus/job-J15` for the Surgeon/Verifier. (`node_modules` was absent, so I ran `npm install` to execute the tests; it is untracked and not part of the change.)