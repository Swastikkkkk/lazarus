The Verifier compares only the count of failing tests against the Triage baseline. The request patient has about 35 network tests that fail at random, so a good job can be rejected when one extra flaky test fails, and a bad job can pass if it breaks one test while a flaky one happens to pass. Make the comparison by test name, and retry once on a flake. Nothing else.

1. Parsing. Add a function in src/agents/verifier.ts that reads the names of failing tests from TAP output (lines like "not ok 12 should work"; drop the number, keep the trimmed name) and from mocha or vitest style output if it is already parsed there. Return a sorted, de-duplicated list. Unit test it with small fixed strings.
2. Baseline. In src/agents/triage.ts, the "tests" checkpoint detail also records failedNames (the list above, capped at 500 names). Older checkpoints without failedNames still work.
3. Verdict. In the Verifier:
   - If the baseline has failedNames, a job fails the test check only when it has a failing test whose name is not in the baseline list. The reason lists up to 5 of those new names.
   - If the baseline has no failedNames, keep today's count rule.
   - If the first run shows new failing names, run the patient test command once more in the same worktree and judge on names that fail in both runs. Log a verifier.tests.retry event with the counts of both runs. Never more than one retry.
   - Record failedNames, newFailures and retried in the verification result and checkpoint.
4. Do not skip, exclude or suppress any test, and do not change the done condition or the policy rules.

Tests use mocks only: a fake command runner that returns canned TAP output. Cover: new failure rejects, flaky name that passes on retry is accepted, a name failing in both runs rejects, baseline without names falls back to counts.

The whole suite must pass with npm test and coverage must stay at or above the current level. No skipped tests. Keep it under 200 lines. Touch only src/agents/verifier.ts, src/agents/triage.ts and their tests.
