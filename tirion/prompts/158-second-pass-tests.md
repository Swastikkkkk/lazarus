Tests only, in test/night.test.ts. Change src/night.ts only if a test shows a real bug, and say so. Start writing tests right away, one group at a time, and run "npx vitest run test/night.test.ts" after each group.

These lines of src/night.ts have no test (from coverage/lcov.info today). Cover them through runNight with the fakes that test/night.test.ts already uses:

1. Lines 517 to 559, the second pass inside a fix round: a round job rejected at verification gets attempt 3 and merges; one that fails again ends as needs_human with attempts 3; one with no time left logs night.time_left with attempt 3; one past the deadline is skipped without a log; and the round's outcome counts merged, needs_human and no_safe_fix jobs.
2. Lines 586 to 636, the watch: git ls-remote failing during a check logs night.watch.failed; a fix round that crashes while planning does not end the night; an error that is not a planning crash does.
3. Lines 1323 to 1349, attempt 2 where the Surgeon reports no_change: uncommitted work in the worktree is committed and verified; existing commits on the job branch log job.reverify_existing and are verified; a clean branch is rejected at the surgeon stage.
4. Lines 1424 and 1425, a failed merge step.
5. Lines 1598 to 1725, small helpers: reach them through resumed nights with odd or broken saved records.

Skip a line that no input can reach. Existing tests pass unchanged.

When you are done run the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
