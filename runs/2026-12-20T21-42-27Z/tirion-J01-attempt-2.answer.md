Done. The work is complete and policy-compliant; per the job rules I left it uncommitted for the Surgeon (3 modified files in the worktree, branch `lazarus/job-J01` at master `8e17b81`).

## What was wrong
All 34 failures traced to expired/weak SSL test fixtures in `tests/ssl/ca/` (baseline errors: `CERT_HAS_EXPIRED`, then `CA signature digest algorithm too weak`):
1. `ca.crt` — expired Feb 2022
2. `client.crt` — expired Nov 2021
3. `localhost.crt` — SHA-1 signed (OpenSSL 3.x rejects it)

## The fix (minimal reissue)
Private keys and CSRs never expire, and certs only need the same CA key to chain — so unlike the rejected attempt (which regenerated every key/CSR → 552 lines + `-----BEGIN` additions), I reissued only the three bad certs using the existing `ca.key` (passphrase from the repo's own scripts) and existing CSRs:
- `ca.crt`: self-signed, same subject, SHA-256, `CA:TRUE`, valid to 2036
- `client.crt`: re-signed from existing CSR, valid to 2029 (per `gen-client.sh`'s 1095 days)
- `localhost.crt`: re-signed from existing CSR, SHA-256, valid to 2036
- `server.crt` untouched (already SHA-256, valid to 2028, chains to the same CA key)

## Verification
- `tests/test-https.js`: **20/20 pass** (baseline: 10 fail)
- `tests/test-tunnel.js`: **26/26 pass** (baseline: crash on `CERT_HAS_EXPIRED`)
- Diff: **3 files, 102 changed lines** (budget 400), **0 added lines containing `-----BEGIN`** — both previous policy violations resolved
- `openssl verify` confirms client/server/localhost certs chain to the new CA

## Notes
- The rejected attempt is preserved on branch `backup-j01-attempt1` (its commit was reset off `lazarus/job-J01`); delete it whenever convenient.
- I did not run the full suite (per instructions); the 1476-passing count is for the Verifier. The `npm test` lint/browser stages have known baseline breakage unrelated to these 34 tests (per prior session notes), so they're outside this job's diff.