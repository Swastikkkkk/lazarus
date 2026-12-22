"/lazarus goodnight 6" must give at least 6 hours of work. The night stops starting jobs about 35 minutes before its deadline, so a 6-hour budget ran only 4.9 to 5.5 hours. Change src/bot/commands.ts and test/bot/commands.test.ts only. Start writing code right away; this is a small change.

1. In dispatchInputs, a long night (hours above LONG_NIGHT_THRESHOLD) sets night_hours to hours + 0.75, written without trailing zeros ("6.75" for 6, "7.5" for 6.75).
2. plan_concerns becomes "tests,security,deps,smells,bugs,coverage" for every night.
3. The reply text still names the hours the person asked for.

Tests: the exact inputs for 6, 7 and a short night. Update the assertions that hold the old two values.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
