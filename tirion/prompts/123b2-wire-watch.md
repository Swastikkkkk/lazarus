Watch rounds, step 2 of 2: wire runWatch and readWatchMinutes (src/rounds.ts, landed in 123b1) into the night. Change src/night.ts and test/night.test.ts only. Start writing code right away.

1. Read readWatchMinutes(env) at the start of runNight with the other budgets, so an invalid LAZARUS_WATCH_MINUTES stops the night before the first job.
2. After runFixRounds returns (fix rounds ended because a round planned no new jobs, or failed), call runWatch with:
   - hasRoomForWatch: the deadline minus now leaves more than watchMinutes plus the after-vitals budget plus needMinutes.
   - waitMinutes: readWatchMinutes(env); sleep: an injectable option on NightOptions (default a real setTimeout promise) so tests never wait.
   - check: run context.steps.triage on the patient without checkpoints and read the npm audit total and the SonarQube issue count from the vitals; read the remote head with the git runner: git ls-remote origin <targetBranch> in the patient checkout, the first hash.
   - fixRound: run one more runFixRounds pass with the same dependencies as the fix rounds, starting at the next round number; return how many new jobs it planned.
   - log: context.logger.log with agent "night"; minutesLeft: whole minutes to the deadline.
3. Skip runWatch when the night stopped for the job cap. When the watch ends because the deadline is near, the night's reason is "deadline".
4. A night resumed during a watch goes straight back to watching (the fix rounds find no new jobs, so this already holds; make sure no round is planned twice).
5. Add watches and changes (from runWatch) to the NightSummary and night.finished.
6. Existing tests must keep passing: by default make the injected sleep resolve at once and give those tests a budget with no room to watch, or update counts only where a watch really runs.
7. Tests with mocks: a night with an empty fix round and room left logs night.watch entries, finishes with reason deadline and counts watches; a watch that sees a new advisory starts a fix round that merges a job; an invalid LAZARUS_WATCH_MINUTES stops the night before the first job.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
