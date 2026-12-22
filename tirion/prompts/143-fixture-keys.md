The codegen policy's no-secrets rule rejects any added line containing "-----BEGIN". In four real nights that rejected a job that only refreshed expired TLS test fixtures. Change src/policy/codegen-policy.ts and test/policy/codegen-policy.test.ts only. The check for real secrets must stay at least as strict. Start writing code right away.

Make checkNoSecrets read the diff per file (use the "--- a/", "+++ b/" and "/dev/null" headers) and apply these rules to added lines:

1. nvapi-, ghp_, github_pat_ and AKIA are rejected everywhere, test files included, as today.
2. A PEM header for something that is public by nature is not a secret: CERTIFICATE, TRUSTED CERTIFICATE, CERTIFICATE REQUEST, NEW CERTIFICATE REQUEST, X509 CRL and PUBLIC KEY.
3. Every other "-----BEGIN" line (any PRIVATE KEY kind, OPENSSH, PGP, or an unknown label) is rejected, with one exception: the file is a test file by isTestFilePath, it existed before (its old side is not /dev/null and changedFiles does not mark it "added"), and the same file's diff also removes a line with a "-----BEGIN ... PRIVATE KEY-----" header. That is an already published fixture key being replaced by another fixture key. A new key file, a key outside the tests, and a key added to a test file that had none stay rejected.
4. A diff with no file headers is treated as unknown, so rule 3's exception never applies to it.
5. When the exception was used, the passing result's detail names the files, for example "Replaced fixture keys in tests/ssl/ca/client.key", so the morning report shows it.

The rejection detail must no longer echo the whole added line for the token patterns: show the pattern and the file only, so a real token never lands in a log. Keep the header line for PEM cases, since the header itself is not secret. Update only the existing assertions that check that echoed text.

Tests: each of the rules above, both ways. Build test tokens by joining strings, so no real-looking token is in the test file.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
