Fix the five failing tests in test/agents/verifier.test.ts. npm test currently reports 5 failed and 264 passed.

The failing tests, all in the "additional branches" blocks:
1. "handles test runner throwing an exception" (about line 671): expects a result flag to be true, but it is false.
2. "handles SonarQube condition with fetchImpl returning error" (about line 833): expects the reason to contain "SonarQube configuration is incomplete", but the reason is "SonarQube measures request failed with ...".
3. "handles SonarQube condition with missing sonar config" (about line 841): same mismatch as 2.
4. "handles npm audit condition with runner throwing" (about line 924): expects false, gets true.
5. "handles npm outdated condition with runner throwing" (about line 943): expects false, gets true.

For each test, decide which side is wrong by reading src/agents/verifier.ts and src/agents/triage.ts:
- If the source behaves correctly and the test expectation is wrong, change the test expectation to match the correct behaviour, and say so in your reply.
- If the source has a real bug (for example, a runner that throws is treated as a pass), fix the source in src/agents/verifier.ts or src/agents/triage.ts, keep the fix minimal, and say so in your reply.
Do not delete any test. Do not weaken an assertion to a weaker one that always passes.

Also:
- Remove the generated folder .vitest/ from git tracking, using git rm -r --cached .vitest, and add .vitest/ to .gitignore.
- Do not create or change anything else under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.
- Do not add any suppression or exclusion.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass with all tests green. Your final reply should be short: for each of the five tests, whether you changed the test or the source and why, plus the final test count and the coverage of src/agents/verifier.ts.
