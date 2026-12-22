Done. Summary:

**Shared cause fixed:** the TLS fixtures in `tests/ssl/ca/` were issued by an expired (2022), SHA1-signed, extension-less v1 CA cert, which modern Node/OpenSSL rejects (`CERT_HAS_EXPIRED`, then `INVALID_PURPOSE`, then "CA signature digest algorithm too weak"). Re-signed the fixtures with the repo's existing keys — no new private keys created:

- `tests/ssl/ca/ca.crt` — re-issued from `ca.key` (passphrase `password`, per the repo's own gen scripts), SHA256, 20 years, with `basicConstraints=CA:TRUE` + `keyCertSign,cRLSign`
- `tests/ssl/ca/localhost.crt`, `tests/ssl/ca/client.crt` — re-signed from their existing CSRs by the new CA, SHA256 (`ca.srl` bumped as a side effect)

**Verification:**
- `tests/test-https.js` alone: all 20 assertions pass, exit 0 — all 10 target strict tests (testGet, testGetChunkBreak, testGetJSON, testPutString, testPutBuffer, testPutJSON, testPutMultipart) now pass.
- Full suite (`npm run test-cov`): failures dropped from 32 → 6. The 10 target tests pass; 16 tunnel tests that failed from the same cert cause also now pass. No test that passed before fails now.

**Still failing (all pre-existing in the baseline run, outside this job's scope):**
- `test-form-data.js` (2 assertions, 400 vs 200 — unrelated to TLS)
- `test-tunnel.js` (4 assertions, now "Protocol http: not supported. Expected https:" — a different, pre-existing error, not the cert cause)

**Left for the Surgeon:** 4 modified files on `lazarus/job-J03` (`tests/ssl/ca/{ca.crt,ca.srl,client.crt,localhost.crt}`), uncommitted as instructed; diff is well under 400 lines.