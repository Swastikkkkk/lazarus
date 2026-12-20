Watch rounds, step 1 of 2: only src/rounds.ts and test/rounds.test.ts. Do not touch src/night.ts in this run. Start writing code right away.

When a fix round plans no new jobs, a real night crew keeps watch until morning instead of going home. Add an exported runWatch(deps) to src/rounds.ts, with injected dependencies only:
deps = { hasRoomForWatch(): boolean, waitMinutes: number, sleep(ms): Promise<void>, check(): Promise<{ auditTotal: number, sonarIssues: number, upstreamHead: string }>, fixRound(): Promise<{ newJobs: number }>, log(event, detail): Promise<void>, minutesLeft(): number }.

1. Take a first check as the baseline. Loop while hasRoomForWatch(): log night.watch { watch, minutesLeft, auditTotal, sonarIssues, upstreamHead } for the check just taken, sleep waitMinutes, then check again.
2. If the new check differs from the last one in a way that can mean new work (auditTotal or sonarIssues went up, or upstreamHead changed), log night.watch.change { watch, before, after } and call fixRound(). Then take a fresh check as the new baseline and go on watching.
3. A watch whose check throws logs night.watch.failed { watch, reason } and goes on with the last good baseline. Never log night.watch without having run its check.
4. Return { watches, changes }.
5. Add exported readWatchMinutes(env): LAZARUS_WATCH_MINUTES, default 20, a positive integer; anything else throws with a clear message, like the night's other budget readers.
6. Tests with mocks and a fake sleep (no real waiting): quiet watches repeat until hasRoomForWatch is false and return the count; an audit increase calls fixRound once and re-baselines; an upstream head change calls fixRound; a decrease does not; a failing check logs night.watch.failed and continues; readWatchMinutes default, valid and invalid values.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
