Raise coverage of src/agents/verifier.ts (about 92% of lines, 83% of branches) with tests only. Touch only test/agents/verifier.test.ts. Do not change any file under src/. Do not skip, disable or loosen any existing test. No network and no real npm: use the injected command and git runners the suite already uses.

Read verifier.ts first and match the real names. Add small tests, each named after the behaviour it checks, for the paths that are not covered yet:

1. verifyJob when the build command fails to start (no exit code): the reason says it "failed to start" and includes stderr, or "unknown error" when stderr is empty.
2. verifyJob when the test command exits non-zero and its output has no test counts: the reason says it "reported no test counts".
3. The policy check: when git ls-tree fails, every policy rule fails with "git ls-tree failed"; when a rule fails, the reasons read "policy:<rule>: <detail>"; when the diff has no changed files, the empty policy result is returned; when the policy step throws, every rule fails with that reason.
4. Changed-file parsing: added and deleted entries in the git diff name-status output come back with status "added" and "deleted".
5. parseLcovCoverage and the coverage helpers: inputs with no lines found, malformed numbers and an empty report return null or undefined as the code does today.
6. checkDoneCondition or the concern mapping: a done condition about vulnerabilities maps to "vulnerabilities", plus any other branch in that mapping that is not yet covered.

Run test/agents/verifier.test.ts first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass with no skipped tests, and verifier.ts line and branch coverage must go up.
