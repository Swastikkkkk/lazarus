The Planner now makes "coverage" jobs (prompt 155): Job.coverageTarget { file, lines } and the done condition "new tests run at least 1 of the 12 untested lines in request.js from 74 to 308 and no other test starts failing". Make the night check and run them. Change src/agents/verifier.ts, src/night.ts and their tests only. Start writing code right away.

verifier.ts
1. checkDoneCondition handles the new condition with job.coverageTarget: read coverage/lcov.info of the worktree (delete it before the test run), count which target lines now have a count above 0. At least one covered, more passing assertions than the baseline total had passing, and no new failures: passed, with the note "covered 9 of 12 target lines; coverage 92.97% to 93.4%". Otherwise failed with the reason. The job's diff may only add or change test files: when any changed file is not a test file, fail with "a coverage job changed library code: <file>". Line numbers stay valid because library code does not change.
2. The baseline is the one recorded by the last triage, so after a merge that added tests the comparison must use that newer number. Look at how the baseline is stored; when a merge changed the passing count, keep the latest verified passed and failed counts and names as the baseline for the next job (checkpoint step "tests-latest", read before the triage "tests" step). A partly or fully fixed test job updates it too, so a test that was fixed earlier in the night and breaks again is a new failure.

night.ts
3. The first plan and each fix round include coverage jobs only when at least one job slot is left after the others. In a fix round, conditions already tried are dropped as today, so an untouched chunk is not planned twice, and a chunk that is partly covered comes back with its new line list. The watch stays as it is and only starts when no job is left.

Tests for every point, with small lcov texts.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
