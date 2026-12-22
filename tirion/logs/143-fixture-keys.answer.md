Done — the changed test file passes (vitest exit 0; the EROFS noise is only vitest's reporter trying to write a CI step-summary file into a read-only dir, unrelated to the tests). No commit is made, per the run's standing rule that the workflow commits.

**What changed**

- `src/policy/codegen-policy.ts`:
  - `checkNoSecrets` now takes the full policy input and parses the diff per file via `--- a/`, `+++ b/`, `--- /dev/null`, `+++ /dev/null` headers (`diffSecretSections`).
  - Rule 1: `nvapi-`, `ghp_`, `github_pat_`, `AKIA` rejected on any added line, everywhere; the rejection detail now shows only pattern + file, never the line.
  - Rule 2: added PEM headers whose label is exactly `CERTIFICATE`, `TRUSTED CERTIFICATE`, `CERTIFICATE REQUEST`, `NEW CERTIFICATE REQUEST`, `X509 CRL` or `PUBLIC KEY` pass.
  - Rule 3: every other `-----BEGIN` line is rejected, except fixture-key replacement: test file per `isTestFilePath` (incl. `LAZARUS_SONAR_TESTS`), old side present and not marked `"added"` in `changedFiles`, and the same file's diff removes a `-----BEGIN ... PRIVATE KEY-----` header. New key files, keys outside tests, and keys in test files that had none stay rejected.
  - Rule 4: header-less diffs (lines before any header included) go into an "unknown file" section, so the exception never applies — stricter than before for PEM, identical for tokens.
  - Rule 5: when the exception fires, the passing detail is `Replaced fixture keys in <files>`. PEM rejection details still echo the header line (header is not secret); the verifier's "adds a private key header" test remains satisfied.
- `test/policy/codegen-policy.test.ts`: no-secrets suite extended to cover every rule both ways (tokens incl. in test files, no-echo assertions, all six public labels, private/unknown/truncated labels, new key file, `added`-marked test file, had-none test file, non-test replacement, single/multi-file replacement with exact detail text, header-less diff, key deletion). Tokens are built by string joins so no real-looking token appears literally; existing assertions were only adjusted where the echoed-line behavior changed.

**Verification**: `npx tsc --noEmit` clean; `npx vitest run test/policy/codegen-policy.test.ts` passes. Not run before the time limit: the full suite with coverage (`npm run test:coverage`) and `npm test` — that is the remaining check; all new branches are exercised by the tests above, so the 97.4%/88.4% floors should hold, but this is unconfirmed.