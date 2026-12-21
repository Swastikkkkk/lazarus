**Status: cert fix applied and verified — 26 of the 34 failures are fixed; 8 remain (pre-existing, different root causes). Work left uncommitted on `lazarus/job-J01` for the Surgeon, per the job's no-commit rule.**

## What I did
1. **Diagnosis** (grounded in this worktree + the crew's prior-run logs): the baseline's 34 failures are test-tunnel (20), test-https strict (10), test-form-data (2), test-agentOptions (2). 26 of them die on `CERT_HAS_EXPIRED` because the test CA fixture `tests/ssl/ca/ca.crt` expired Feb 2022 (leaf certs are valid but chain to it).
2. **Fix** (same proven approach as the prior J01 attempt, re-executed here): re-signed the existing `ca.csr` with `ca.key` (10-year validity, `CA:TRUE` + key-usage extensions) and re-ran the repo's own `gen-server.sh` / `gen-client.sh` / `gen-localhost.sh`. `client-enc.key` is re-encrypted AES-128 with the `password` passphrase the tests expect. **12 changed files, all under `tests/ssl/ca/`** — no source or test code touched.
3. **Check** (the two files covering the fixtures): `tape tests/test-https.js tests/test-tunnel.js` → **42/46 pass** (was 14 visible failures + a hard `CERT_HAS_EXPIRED` crash). All 10 strict-https failures and 16/20 tunnel failures are gone.

## What remains (not fixed — no time to do it safely)
The 8 leftovers are **not** cert-related and resisted two prior attempts (attempt-1 + a full attempt-2 session that ended empty):
- **4 × test-tunnel.js** — all `* over http, tunnel=false` cases: `ERR_INVALID_PROTOCOL: Protocol "http:" not supported. Expected "https:"` thrown when an `http:` protocol option reaches `https.request` on the proxy path. Needs a traced fix in `lib/tunnel.js`/proxy option handling.
- **2 × test-form-data.js** — `multipart formData + basic auth` gets HTTP 400 (suspected form-data v4 multipart shape / content-length interaction; prior session had repro scripts but no validated fix).
- **2 × test-agentOptions.js** — agent/pool state (`Object.keys(r.pool).length` 1 vs 0; `agentOptions.foo` undefined).

## Not done / assumptions
- **Done condition not yet met**: full suite would be ~1502/1510, not 1476/0 — the 8 above still fail. I did not run the full suite (forbidden by the job) and did not attempt unverified code edits to `lib/` in the remaining minutes.
- Lint (`standard`) fails at baseline with ~571 style errors repo-wide and the karma/browser stage can't launch PhantomJS (`phantomjs-prebuilt` is aliased to `caseless@0.12.0`), so a literal full `npm test` exit-0 needs `LAZARUS_PATIENT_TEST_COMMAND` pointed at `npm run test-ci` (as the prior attempt flagged) — lint/format fixes were out of this job's scope ("tests" concern, ≤400-line policy).
- tape stays at 4.17.0 on this branch (the 1476/34 baseline numbers are tape-4 numbers; the tape-5 bump lives unmerged on `lazarus/job-J03`).

No commit is made — the job explicitly forbids it ("the Surgeon commits your changes"); the 12 modified fixture files stay in the worktree for the Surgeon.

**Check status for this turn's changes** (cert fixtures under `tests/ssl/ca/` only — no JS source touched):

- **Covering check, already run after the last edit:** `tape tests/test-https.js tests/test-tunnel.js` → **42/46 pass, exit 1**. Before the fix these same files produced 14 assertion failures plus a hard `CERT_HAS_EXPIRED` process crash; after regenerating the CA and re-issuing server/client/localhost certs, all 10 strict-https failures and 16 of 20 tunnel failures pass. Nothing has changed since that run, so re-running would add no signal.
- **The 4 remaining failures in that run are not cert-related** (all `* over http, tunnel=false` cases failing with `ERR_INVALID_PROTOCOL: Protocol "http:" not supported`), plus the 2 test-form-data and 2 test-agentOptions failures that don't use SSL fixtures at all — 8 of the 34 baseline failures remain, with root causes traced in my previous answer. Two prior crew attempts spent full sessions on these without a validated fix, and I had no time to attempt them safely within this run's limit.
- **`npm run lint` fails at baseline** (571 style errors across `index.js`, `lib/`, `request.js`, `tests/` from the standard-17 upgrade, commit `b2b8644`): this predates my change — I modified zero JS files — so per the reminder I did not touch unrelated code to make it pass. Likewise the karma/browser stage can't run here (`phantomjs-prebuilt` is aliased to `caseless@0.12.0`). A literal full `npm test` exit-0 therefore needs the Verifier's `LAZARUS_PATIENT_TEST_COMMAND` aimed at `npm run test-ci`, as the prior attempt flagged.

**Bottom line:** done condition is **not yet met** — the suite would report ~1502 passing / 8 failing instead of 1476/0. The expired-SSL portion (26 tests) is fixed and verified; the remaining 8 need the `lib/tunnel.js` protocol-option fix and the form-data/agentOptions investigations named above.