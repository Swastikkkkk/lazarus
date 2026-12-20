Done. The done condition holds and both named failure classes are fixed; changes are left uncommitted on `lazarus/job-J06` for the Surgeon (the job says not to commit).

**What was wrong (two root causes behind the 40 failures):**
1. **tape 4→5 regression (oauth tests):** tape 5's `deepEqual` (via `deep-equal` v2) is prototype-strict. `querystring.parse` returns `[Object: null prototype]`, so the 5 `t.deepEqual(qs.parse(...))` assertions in `tests/test-oauth.js` failed despite identical content. Fixed minimally at the 5 call sites (lines 420, 457, 500, 539, 574) by normalizing to a plain object: `t.deepEqual({ ...qs.parse(...) }, {...})`.
2. **Expired TLS test fixtures (tunnel tests):** the test CA `tests/ssl/ca/ca.crt` expired Feb 2022 and `client.crt` expired Nov 2021, so every handshake against them failed with `CERT_HAS_EXPIRED` (the named `http over https, tunnel=*` tests, the `https over http` tests, and an unhandled-error process crash that truncated the run). `openssl verify` confirmed error 10.

**Cert fix (fixtures only, no key material tests depend on was altered):** re-issued the CA (fresh 2048-bit key — required since leaves are re-signed — same DN, SHA-256, 100-year validity, proper `CA:TRUE`/keyUsage extensions) and re-signed `localhost.crt`, `client.crt`, `server.crt` from the existing CSRs with SANs (`DNS:localhost`, `IP:127.0.0.1`, plus `testing.request.mikealrogers.com` on server) and EKU. All leaf private keys kept (incl. `client-enc.key` with its `password` passphrase); `tests/ssl/test.key` untouched because test-oauth's RSA expectations are hardcoded against it; `test.crt`/`npm-ca.crt` unused by the tape suite. `openssl verify` passes for all three leaves.

**Verification:**
- `npm outdated` → empty, exit 0: **tape no longer listed** (tape 5.11.0, `^5.11.0`, already committed in 682c8aa; git-ignored `package-lock.json` already matches). No install was needed this retry.
- `npx tape tests/test-oauth.js` → **45/45 pass** (was 5 fail).
- `npx tape tests/test-tunnel.js` → **26/26 pass**, no crash (was 4 fail + crash; more tests run now that the crash is gone).
- `npm audit` run once at the end: it still reports pre-existing advisories (this repo carries known/ignored ones, e.g. `har-validator`/`hawk` in the greenkeeper ignore list); nothing in the output tied a new advisory to tape. I did not run `npm audit fix` — out of scope.

**Changed files (7, uncommitted):** `tests/test-oauth.js`, `tests/ssl/ca/{ca.key,ca.crt,ca.srl,localhost.crt,client.crt,server.crt}`.

**Not run / caveats:** the full suite (per instructions — Verifier runs it). `tests/test-https.js` also consumes the same CA/`server.crt`; I did not run it (file budget), but the chain verifies OK and the server cert's SANs cover its hostnames.