The night of Dec 22 finished its real work after 94 minutes and then sat in ten watch loops for 3 hours 20 minutes, because runWatch only stops at the deadline. A crew with nothing left to do should finish and hand over. Change src/rounds.ts, src/night.ts and their tests; if src/nurse or src/handover print the finish reason, teach them the new one too, with tests. Start writing code right away.

1. WatchDeps gets maxQuiet: number. runWatch counts quiet checks in a row: a check that reveals no new work adds one, a change resets the count to 0, and a failed check leaves it as it is. When the count reaches maxQuiet the watch ends. WatchResult gets quietStop: boolean, true when it ended this way.
2. readWatchMaxQuiet(env) reads LAZARUS_WATCH_MAX_QUIET, a positive integer, default 1, with the same strict parsing and error style as readWatchMinutes. runNight validates it at the start, next to the other budgets.
3. NightFinishReason gets "all_work_done". The night finishes with it when the watch ended with quietStop. A watch that ran to the deadline still finishes with "deadline".
4. The first watch wait must not be longer than needed: the default of LAZARUS_WATCH_MINUTES becomes 5 instead of 20.
5. night.finished is logged as today, so the Nurse, the morning report and the chat card run right after it. Wherever a reason is shown to people, "all_work_done" reads "finished early, no work left".

Tests: one quiet check ends the watch; a change resets the count; a failed check does not count; maxQuiet 3; bad values stop the night before the first job; the finish reason in both cases. Existing watch tests that expect a loop until the deadline pass a large maxQuiet instead, with their other assertions unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
