Committed `ea0c5d2` on `lazarus/job-J02` (14 files), and `npm run lint` now exits 0.

**Done this run** (on top of the previous attempt's karma-tap install fix):
- **Regenerated expired SSL fixtures** in `tests/ssl/ca/` — the CA (expired Feb 2022) invalidated everything it signed, killing 14 assertions in `test-https.js`/`test-tunnel.js`. New CA + server/localhost/client certs (long validity, matching subjects/CNs, `client-enc.key` still passphrase `password`) were committed.
- **Lint**: `standard`'s cache wrote to read-only `~/.standard-cache` (EROFS). The `lint` script now redirects `HOME` into `node_modules/.cache/standard-home/` so the cache lands inside the workspace. Verified: lint exits 0.
- **Browser leg**: PhantomJS 2.1.1 crashes parsing the modern system OpenSSL config; `test-browser` now runs with `OPENSSL_CONF=/dev/null` (verified the binary starts with that). The full karma run itself is **untested**.

**Remaining — `npm run test` does not yet exit 0:**
1. `tests/test-form-data.js` "multipart formData + basic auth": the 401→retry path returns HTTP 400/empty body on Node 22 (2 failing assertions; root cause not yet diagnosed — not cert-related, it's plain HTTP).
2. The karma/PhantomJS browser leg needs a full run to confirm it passes end-to-end with the OPENSSL_CONF workaround.
3. Re-run the full tape suite to confirm the cert regeneration turned `test-https.js` and `test-tunnel.js` green (they failed only on `CERT_HAS_EXPIRED`, so regeneration should fix them, but it hasn't been re-verified).