Done. Summary of the retry:

**Job state (deps):**
- `package.json` has `karma-tap: ^4.2.0` (committed as `a1a0f9d` by the Surgeon); registry latest is 4.2.0, 4.2.0 is installed, and `npm outdated` no longer lists karma-tap — done condition holds. `package-lock.json` (gitignored, local) is synced to 4.2.0. No install needed this retry (0 of 2 used).

**Fixed failure — `non-redirected request is timed > should be equal`:**
- Root cause: the test compared sub-millisecond `performance-now`-derived values against a wall-clock `Date.now()` window (`end - start`), which truncates to whole ms. A 300-request probe showed `timingPhases.total <= (end - start)` violated **203/300** times — a structural clock-mismatch flake, not caused by the karma-tap bump (the test passed 30/30 isolated runs, bare and under nyc).
- Fix (`tests/test-timing.js`, +6/−2): added the 1ms wall-clock truncation tolerance to the two boundary comparisons (`elapsedTime <= (end - start) + 1`, `timingPhases.total <= (end - start) + 1`), mirroring the J02 precedent that hardened this same test's ms-boundary assertion. All other assertions (ordering, types, prop-name deepEquals) untouched.
- Verified: hardened assertions now hold **0/300** violations; `node tests/test-timing.js` passes 43/43.

**Audit (run once, at end):** 41 vulnerabilities remain — the pre-existing codecov/teeny-request and other chains noted in prior jobs; nothing introduced by karma-tap.

**Left for the Verifier:** `tests/test-timing.js` is the single uncommitted change on `lazarus/job-J27` (I did not commit, per Surgeon-commits rule); the karma-tap bump is already committed. Assumption: the `elapsedTime > 0` assertion was left as-is — it passes in every real test-process run (the probe's failures there are a hot-loop-only artifact of sub-0.5ms back-to-back requests that the test never performs).