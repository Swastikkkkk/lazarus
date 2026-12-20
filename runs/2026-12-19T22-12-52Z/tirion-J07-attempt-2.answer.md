Done. Both covering test files pass fully, and the done condition holds.

## What was done

**Root causes of the 40 new failures (two, not one):**
1. **tape 5's strict `deepEqual`** — tape 5 compares prototypes (`deep-equal` with `strict: true`), while `qs` 6.17.2's `parse()` returns null-prototype objects. tape 4's loose comparison tolerated this; tape 5 does not.
2. **Expired TLS test fixtures** — `tests/ssl/ca/ca.crt` expired Feb 2022 and `client.crt` Nov 2021 (plus the 1024-bit CA key), so every TLS test in `test-tunnel.js` failed with `CERT_HAS_EXPIRED`, and one unhandled error crashed the whole test process mid-run.

**Changes (uncommitted, left on `lazarus/job-J07` for the Surgeon):**
- `tests/test-oauth.js` — 5 assertions (lines 420, 457, 500, 539, 574): `t.deepEqual(qs.parse(...), ...)` → `t.deepLooseEqual(...)`, tape 5's exact equivalent of tape 4's deep-equality semantics (note: tape 5's `looseEqual` is shallow `==`, so I used `deepLooseEqual`).
- `tests/ssl/ca/` — regenerated the CA (new 2048-bit key, encrypted with the existing `password`, `CA:TRUE`, valid to 2126) and re-issued `localhost.crt` (with `SAN=DNS:localhost,IP:127.0.0.1`) and `client.crt` from the existing keys/CSRs, re-encrypted `client-enc.key`. Verified with `openssl verify`: OK.
- `package.json`/lockfile: tape `^5.11.0` was already in place from the prior attempt (commit ac6d75c); tape 5.11.0 is installed. **No install was needed this retry** (0 of the 2 allowed).

**Verification:**
- `node tests/test-oauth.js` → **45/45 pass**
- `node tests/test-tunnel.js` → **26/26 pass** (was failing + crashing the process)
- `npm outdated` → tape not listed (only out-of-scope `standard`/`taper`) — **done condition met**
- `npm audit` run once at the end: reports pre-existing advisories in other dev deps (karma/standard chain), none introduced by tape; not addressed since they're outside this job's scope.

**Not run / remaining:** the full `npm run test-cov` suite (forbidden for me; the Verifier runs it). I did not run `test-https.js` (test-file budget); it references `ssl/ca/server.key`/`server.crt`, which were not present in the fixture dir — if absent, that file fails at require time independently of tape and of my changes (pre-existing condition). No commit made, per the Surgeon workflow.