The tests concern is now split into one job per test file, but every ticket is still called "Get the test suite passing", so the Jira board shows several tickets with one name. Change src/jira/titles.ts and test/jira/titles.test.ts only. Start writing code right away; this is a small change.

1. For a tests job whose title names a file after "in", the name is "Fix 10 failing tests in test-https.js" ("Fix 1 failing test in ..."): the count from the title and only the file's base name. Without a count it is "Fix failing tests in test-https.js".
2. "Fix the 3 failing tests with no known file" becomes "Fix 3 failing tests". Any other tests job keeps "Get the test suite passing".
3. The 60-character limit and its fallback stay; the fallback for tests is "Fix failing tests".

Tests for each form, the summary with the job id, and a very long file name. Existing tests pass unchanged unless they hold the old name for a per-file title.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
