**Done for now — 26 of 34 failures fixed; 8 remain, with root causes narrowed.** No commit made (Surgeon commits); working tree holds only the cert fixture changes.

**What I did**
1. One triage run of the tape suite confirmed the job's numbers exactly: **1510 tests, 1476 pass, 34 fail**. Failures mapped to: test-tunnel.js (20), test-https.js (10), test-form-data.js (2), test-agentOptions.js (2).
2. **Root cause of 26 failures:** the test CA fixture `tests/ssl/ca/ca.crt` expired **Feb 2022** (client.crt expired 2021), so every strict-SSL/`ca`-trusting test died with `CERT_HAS_EXPIRED`.
3. **Fix:** re-signed the existing `ca.csr` with the existing `ca.key` (new 10-year validity, `CA:TRUE` constraints) and re-ran the repo's own `gen-server.sh`, `gen-client.sh`, `gen-localhost.sh` to reissue server/client/localhost certs. The client key stays AES-encrypted with the `password` passphrase the tests expect. 12 changed files, all under `tests/ssl/ca/`.

**Verification** (the two files covering the change): `npx tape tests/test-https.js tests/test-tunnel.js` went from 30 failures to **4** — all 10 https and 16 of 20 tunnel failures are gone.

**Remaining 8 (pre-existing, different root causes)**
- **4 × test-tunnel.js**: `Protocol "http:" not supported. Expected "https:"` — Node's `ERR_INVALID_PROTOCOL`, thrown when `https.request` receives an `http:` protocol option in the https-proxy tunnel path (`httpOverHttps` etc.). Not cert-related; present in the original triage too. Needs tracing where `protocol` leaks into tunnel/proxy request options.
- **2 × test-form-data.js**: upload gets HTTP 400 from the test server — likely form-data v4 multipart output shape.
- **2 × test-agentOptions.js**: `Object.keys(r.pool).length` 1 vs 0, and `agentOptions.foo` undefined — agent/pool state interaction.

**Not run:** lint, full suite, and the karma/browser stage of `npm test` (note: `phantomjs-prebuilt` is aliased to `caseless@0.12.0` in package.json, so the browser stage can't launch a real PhantomJS in this environment — the Verifier may need `LAZARUS_PATIENT_TEST_COMMAND` pointed at `npm run test-ci`).