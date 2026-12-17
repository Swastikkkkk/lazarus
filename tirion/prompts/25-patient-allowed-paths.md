Make the codegen policy's allowed-paths rule fit the patient repo, not Lazarus. A dry run on the request fork had a good Surgeon commit rejected with "File .verify-install is outside allowed paths (src/, test/, package.json, tsconfig.json, vitest.config.ts)". Those prefixes are Lazarus's own layout. The patient (request) keeps its code in lib/, request.js, index.js and tests/.

Change src/policy/codegen-policy.ts and the code in src/agents/verifier.ts that builds its input:

1. The verifier passes the list of files tracked in the patient at the job's base commit (git ls-tree -r --name-only on the base, run in the job worktree). Tests inject this list; no real git in unit tests.
2. A changed file is allowed when it was tracked at the base, or it is new and its directory already held tracked files at the base, or it is package.json or package-lock.json at the root.
3. Always rejected, whatever the list says: anything under .github/ or node_modules/, any path with "..", and any new file at the repo root whose name starts with a dot (scratch files like .verify-install).
4. LAZARUS_ALLOWED_PATHS (comma-separated path prefixes) replaces rule 2 when set. Unset means rule 2.
5. The rejection detail names the file and which rule it broke, in one short sentence.
6. Keep every other policy rule exactly as it is.

Tests: a tracked lib/ file passes; a new file in tests/ passes; a new root dot-file fails; .github/ fails even if listed; LAZARUS_ALLOWED_PATHS overrides; the Lazarus repo's own layout still passes when its tracked list is given.

Keep the change under 250 lines. Touch only codegen-policy.ts, verifier.ts, their tests and one README line.
