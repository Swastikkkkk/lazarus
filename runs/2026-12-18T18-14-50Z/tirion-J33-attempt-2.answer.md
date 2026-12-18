Done. test-defaults.js is clean (its `b` is JSON-parsed — normal prototypes — and its server-side `qs` is npm's qs, round-tripped through JSON anyway). Wrapping up:

## What was done

**Job J33 (tape → latest):** done condition already held on arrival — package.json has `tape: ^5.11.0` (committed as `94720fc` by the prior attempt), tape 5.11.0 is installed, and `npm outdated` no longer lists tape. No install was needed this session (0 of the 2 allowed).

**The 40 gate failures had two root causes, both fixed:**

1. **tape 5 strict `deepEqual` vs null-prototype objects** — `tests/test-oauth.js` uses Node's `querystring` module (aliased `qs`), whose `parse()` returns null-prototype objects. tape 5's `deepEqual` (deep-equal v2, `strict: true`) compares prototypes, so 5 assertions comparing `qs.parse(...)` against object literals failed (repro confirmed: strict → `false`, tape 4's loose compare → `true`). Fixed by wrapping the parsed value: `t.deepEqual(Object.assign({}, qs.parse(...)), {...})` at the 5 sites (lines 420, 457, 500, 539, 574). test-oauth.js was the only `querystring` consumer in the suite.

2. **Expired TLS fixtures** (`CERT_HAS_EXPIRED` in test-tunnel.js, which also crashed the process via an unhandled error) — `ca.crt` expired Feb 2022 and `client.crt` Nov 2021. Regenerated in `tests/ssl/ca/`: new 2048-bit `ca.key` with a self-signed `ca.crt` (100-year validity), and re-signed `server.crt`, `localhost.crt` (10y), `client.crt` (3y) from the existing CSRs/keys; `openssl verify` passes for all three. `client-enc.key` (password `password`) and `test.crt`/`test.key` were left untouched — the latter is only used where validation is disabled or for RSA signing.

## Verification

- `node tests/test-oauth.js` → exit 0, **0 failures** (was 5)
- `node tests/test-tunnel.js` → exit 0, **0 failures** (was 5 + crash)
- `npm audit` run once at the end: 40 vulnerabilities, all pre-existing chains documented in project memory (e.g. elliptic has no patched release); none involve tape and none were introduced here.
- Full suite not run (Verifier's job). Note test-https.js's strict-HTTPS tests are skipped under `test-cov` by design (`running_under_istanbul` guard), so they don't gate this job.

## Left for the Surgeon

Uncommitted on `lazarus/job-J33`, per instructions: `tests/test-oauth.js` + 5 cert files in `tests/ssl/ca/`. The gate's failure list was truncated, but both reproduced failure classes are eliminated and the affected files run fully green; if the Verifier sees anything left, it would have to be a class not reproducible from the evidence I had.