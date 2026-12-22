Change src/rounds.ts and test/rounds.test.ts only. Start writing code right away; this is a small change.

runWatch now returns with no watches when its very first check fails, so one short network error at that moment ends a night that still has hours left. Instead: log night.watch.failed with watch 0 and the reason, wait waitMinutes, and try the first check again while hasRoomForWatch() is true. Only when there is no room left does it return with { watches: 0, changes: 0 }. After a good first check everything goes on as today.

Tests: the first check fails once, then works, and the watch goes on; it fails until there is no room; a good first check changes nothing. Existing tests pass unchanged, except one that expects the early return.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
