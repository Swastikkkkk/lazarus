All verified. Final state:

## What I did for the task

**Fix (javascript:S7727)** in `lib/tunnel.js:163` — the only change on the branch:

```js
// before
proxyHeaderExclusiveList.forEach(request.removeHeader, request)

// after
proxyHeaderExclusiveList.forEach(function (header) {
  request.removeHeader(header)
})
```

No function is passed directly to `.forEach(…)`; behavior is preserved. Style matches the file's ES5 convention (2-space indent, function expression).

## What the checks show

- **`node --check lib/tunnel.js`** — passes.
- **Project lint `standard` (9.0.2, the version the repo pins in devDependencies)** on `lib/tunnel.js` — **exit 0, clean**. Two notes on earlier failures, neither caused by my change:
  - The first project-standard attempt crashed with `EROFS`/sandbox denial on `/home/runner/.standard-cache` (standard's cache dir, outside the writable roots) — the linter never ran. Re-ran with that exact dir granted; it then passed cleanly.
  - The earlier `npx standard lib/tunnel.js` failure was `npx` downloading **standard@17** from the network instead of the project's pinned v9. It reports only pre-existing warnings on untouched code (`no-var` on the file's ES5 `var` declarations, an indent warning at line 117, `url.parse` deprecation) — none on the changed lines, and not the repo's configured linter. Per the recovery instruction I did not modify unrelated code to silence it.
- **`tests/test-proxy-connect.js`** (covers the changed `proxyHeaderExclusiveList` removal path) — **5/5 pass**.
- **`tests/test-tunnel.js`** — all HTTP tunnel tests pass; the HTTPS tests fail with `CERT_HAS_EXPIRED`. Verified by stashing my change and re-running: identical failures on the unmodified file — the test CA expired Feb 2022, a pre-existing environment issue.

Change left uncommitted on `lazarus/job-J15` for the Verifier; done condition (no S7727 in `lib/tunnel.js`) holds.