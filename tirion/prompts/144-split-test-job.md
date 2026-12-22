The night of Dec 22 had one job, "Fix the 34 failing tests", with the done condition "npm test exits 0 and reports 1476 passing and 0 failing". It could never pass: fixing 34 tests gives 1510 passing. The Surgeon fixed 32 of the 34 and the work was thrown away. Split that job by test file. Change src/agents/triage.ts, src/agents/planner.ts and their tests only. Another prompt changes the Verifier later, so do not touch it. Start writing code right away.

triage.ts
1. Add an exported interface FailedTestGroup { file: string; names: string[]; errors: string[] } and an optional failedGroups?: FailedTestGroup[] on VitalsTestResult.
2. Add an exported parseFailedTestGroups(output: string, repoPath: string): FailedTestGroup[]. For each TAP "not ok" block (up to the "  ..." line), file is the first path in the block that is under repoPath, not in node_modules, and is a test file (under test/ or tests/, or named *.test.js or *.spec.js), made relative to repoPath. The "at:" line can point at library code, so read the stack lines too. A real block looks like this:
not ok 314 should be equal
  ---
    operator: equal
    expected: 200
    actual:   400
    at: Request._callback (/repo/tests/test-form-data.js:114:9)
    stack: |-
      Error: should be equal
          at Request._callback (/repo/tests/test-form-data.js:114:9)
  ...
names uses exactly the same "header > assertion" names, duplicates kept, that parseFailedTestNames gives. errors holds at most 3 distinct "actual:" values for the file, each cut to 160 characters. Groups are sorted by file. Failures with no test file found go into one group with file "".
3. Fill failedGroups wherever the tests step fills failedNames.

planner.ts
4. Add optional targetTests?: string[] and testFile?: string to Job, carried through toJob.
5. When vitals.tests.failedGroups has at least one group with a non-empty file, the tests seed becomes one job per such group, smallest group first and then by file name. Title: "Fix the 10 failing tests in tests/test-https.js" ("Fix the 1 failing test in ..." for one). Done condition: "the 10 failing tests in tests/test-https.js pass and no other test starts failing" ("the 1 failing test in ... passes and no other test starts failing" for one). targetTests is the group's names. A group with file "" becomes one last job, title "Fix the 3 failing tests with no known file", done condition "the 3 failing tests in unknown pass and no other test starts failing".
6. The prompt note of each such job lists up to 20 distinct test names and the errors, then these lines: "Fix the shared cause, not each test one by one. Other files may fail for the same cause; that is fine, but keep the diff under 400 changed lines." "If a TLS certificate fixture expired or is signed too weakly, sign a new certificate with the key that is already in the repo. Do not create new private keys." "npm test also runs lint, which fails for older reasons. Do not fix lint; run only the test file named above." "Wrap every command that can hang in timeout 60."
7. With no failedGroups the old single job stays, but its done condition becomes possible: reports (passed + failed) passing and 0 failing. Update the two existing planner tests that assert the impossible number.

Tests: a TAP output with failures in three files, one block whose at: line is library code, one block with no test path; the jobs' order, titles, done conditions, targetTests and prompt text; the single-job fallback.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
