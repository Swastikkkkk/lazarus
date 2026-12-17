Make every test in the repository pass. npm test currently has failures, all in test/agents/verifier.test.ts. Run npm test first to see the current list. Prompt 15 may already have fixed some of them; work from the current state.

Known failing tests (names as shown by vitest, in the "verifyJob additional branches" and "checkDoneCondition additional branches" blocks):
- does not resume when checkpoint status is running
- does not resume when checkpoint detail is not a VerificationResult
- handles no build script (chosen.name === null)
- handles test runner throwing an exception
- handles coverage report missing
- handles test exit code non-zero
- logs job.rejected when verification fails
- handles attempt parameter for checkpoint step
- handles SonarQube condition with fetchImpl returning error
- handles SonarQube condition with missing sonar config
- handles npm audit condition with runner throwing
- handles npm outdated condition with runner throwing

Background: prompt 14 added a codegen policy check (src/policy/codegen-policy.ts) that runs in src/agents/verifier.ts before the build step. Most of the new failures probably come from that. The policy check must run first, but the tests were written before it existed, so their mocks may not supply what it reads (the diff, the changed files, the commit message, the test counts). Check each failing test against the source.

For each test, decide which side is wrong:
- If the test expectation no longer matches correct behaviour, update the test to the correct behaviour, and say so.
- If the source has a real bug, fix the source minimally, and say so.
- If the policy check makes the test's mocks incomplete, supply the mock inputs the policy check needs, and say so.

Rules:
- Do not delete any test. Do not weaken an assertion to one that always passes. Do not add skip, only, todo or any suppression.
- Do not change any policy rule in src/policy/codegen-policy.ts to make a test pass. If a policy rule itself is wrong, say which rule and why in your reply, and leave it as is.
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.

Before you finish, run npm run build, npm test and npm run test:coverage and make them all pass. Your final reply should be short: for each failing test, the change and whether it was the test, the source, or the mock; then the final test count and the coverage of src/agents/verifier.ts and src/policy/codegen-policy.ts.


Note: run 50059951535 (prompt 16) finished its work but its commit failed with a rebase conflict in test/agents/verifier.test.ts, so nothing was saved. Run npm test first and work from the current files on main. Keep your changes small so they do not overlap with other edits.
