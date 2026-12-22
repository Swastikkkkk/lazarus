Three rules that prompt 154 asked for and did not get to. Change src/agents/verifier.ts, src/night.ts (only preCheckTargetTests) and their tests. Start writing code right away; keep it small.

1. A crashed test process must never look like a fix. When a change makes the runner die early, the target tests are missing from the output, so they look fixed. In verifyJob compare the number of assertions that ran (passed + failed) with the baseline total from the triage "tests" checkpoint (passed + failed, when both are numbers). When fewer ran, take the larger total of the run and its retry (run the one retry for this reason too), and if it is still smaller, reject with "only 900 of 1510 baseline assertions ran, so the result cannot be trusted". This holds for every job. With no baseline total or no parsed counts, behave as today, except that a target-test job with no parsed counts fails.
2. checkTargetTestsDoneCondition must compare counts: a name that is in targetTests twice and fails once now is one fixed and one left.
3. preCheckTargetTests uses the same two rules: enough assertions ran, and counts per name. Otherwise the job runs as normal.
4. Tests for all three, plus the paths of preCheckTargetTests that have no test yet: already done, still failing, install failed, timeout, unreadable names, crashed run.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
