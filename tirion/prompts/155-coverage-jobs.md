When the crew runs out of failing tests, advisories and Sonar issues it only watches the patient: 3 hours 20 minutes in the night of Dec 22. Give it useful work instead: tests for lines of the patient that no test runs. Change src/agents/triage.ts, src/agents/planner.ts, src/agents/planner-agent.ts, src/agents/verifier.ts, src/night.ts, src/jira/titles.ts and their tests; src/nurse only where a concern name is listed. Start writing code right away.

triage.ts
1. Export interface CoverageGap { file: string; lines: number[]; total: number } and parseLcovGaps(report: string, repoPath: string): CoverageGap[]. From SF, DA and end_of_record: file relative to repoPath, lines whose count is 0 in ascending order, total is the number of DA lines. Skip files with no uncovered line, files outside repoPath, node_modules and test files. Sorted by file.
2. After the tests step, buildVitals reads coverage/lcov.info in the patient and adds coverageGaps to the tests result (optional field; absent when the file is missing or cannot be read). Delete an old coverage/lcov.info before the test run so stale data is never used.

planner.ts
3. New concern "coverage", last in CONCERN_ORDER, also allowed in LAZARUS_PLAN_CONCERNS. One job per chunk of at most 12 uncovered lines of a file, chunks in line order, files with the fewest uncovered lines first. Job gets optional coverageTarget: { file: string; lines: number[] }.
4. Title: "Add tests for 12 untested lines in request.js (lines 74 to 308)", or "Add a test for 1 untested line in lib/auth.js (line 23)". Done condition: "new tests run at least 1 of the 12 untested lines in request.js from 74 to 308 and no other test starts failing" (same form with 1 of the 1 and from 23 to 23).
5. The prompt lists the line numbers and says: "Read those lines and the code around them, then add tests that make the library take these paths and assert what it returns, sends or emits. A test that only calls code without checking a result is not accepted." "Put them in the existing test file for this area, or in a new tests/test-<topic>.js, in the style of the tests there. They run with tape on local servers only: no network." "Do not change library code or existing tests. If a line cannot be reached, leave it and say so." "If a new test shows a real bug in the library, do not change the library; describe the bug in your final answer." Also the timeout 60 line used by the test jobs.
6. When other concerns have jobs, coverage jobs come after all of them, also in the order the Planner agent returns: whatever priority the model gives, coverage jobs run last. The model gets at most the first 20 candidate jobs in its prompt; the rest keep the rule order after them.

verifier.ts
7. checkDoneCondition handles the new condition with job.coverageTarget: read coverage/lcov.info of the worktree (delete it before the test run), count which target lines now have a count above 0. At least one covered, more passing assertions than the baseline total had passing, and no new failures: passed, with the note "covered 9 of 12 target lines; coverage 92.97% to 93.4%". Otherwise failed with the reason. The job's diff may only add or change test files: when any changed file is not a test file, fail with "a coverage job changed library code: <file>". Line numbers stay valid because library code does not change.
8. The baseline is the one recorded by the last triage, so after a merge that added tests the comparison must use that newer number. Look at how the baseline is stored; when a merge changed the passing count, keep the latest verified passed and failed counts and names as the baseline for the next job (checkpoint step "tests-latest", read before the triage "tests" step). A partly or fully fixed test job updates it too, so a test that was fixed earlier in the night and breaks again is a new failure.

night.ts
9. The first plan and each fix round include coverage jobs only when at least one job slot is left after the others. In a fix round, conditions already tried are dropped as today, so an untouched chunk is not planned twice, and a chunk that is partly covered comes back with its new line list. The watch stays as it is and only starts when no job is left.

titles.ts: a coverage job's ticket reads "Add tests for request.js"; guessConcern returns "coverage" for "untested line". The Nurse, the report and the chat card treat a merged coverage job like any other merged job.

Tests for every point, with small lcov texts. Existing tests that list all concerns get the new one.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
