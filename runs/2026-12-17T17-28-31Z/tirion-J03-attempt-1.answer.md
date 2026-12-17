Final status:

**This turn's changes:** none — `git status` is clean and the branch still points at master tip `3c0cddc`, so there is nothing to commit and no failure can be caused by my edits. The `test-ci` failures all pre-date this turn.

**Checks run and what they show:**
- `npm run lint` — exit 0, passes (needed `~/.standard-cache` granted as a write path; standard@9 hardcodes that cache location outside the sandbox's writable roots).
- `npm run test-ci` — exits 21, **1526/1547 assertions pass, 21 fail**, all pre-existing on this Node 22 environment:
  - `test-https.js` 10/20 and `test-tunnel.js` 3/7 — `CERT_HAS_EXPIRED` from long-expired fixture TLS certs in `tests/ssl`/`fixtures`; Node 22 rejects them outright.
  - `test-form-data.js` 43/45 — "multipart formData + basic auth" returns 400 vs 200 (`tests/test-form-data.js:114-115`); form-data@2.3.2/modern-Node multipart incompatibility.
  - `test-timing.js` 42/43 — one assertion `expected: true, actual: false` at `tests/test-timing.js:89` ("redirected request is timed with rollup"), consistent with a timing race on a loaded machine.
- `npm test` overall — still fails at the `test-ci` leg, so `test-browser` (PhantomJS/Karma) was never reached and remains unverified.

**What remains for the Verifier (per your recovery rule I did not touch unrelated code to force a pass):** regenerate long-lived SSL fixture certs (clears 14 failures), then investigate the form-data 400, then the timing assertion. Environment blockers I hit that only the harness can lift: the peer-dependency conflict requiring `--legacy-peer-deps` and the read-only `~/.standard-cache` path standard needs for its lint cache.