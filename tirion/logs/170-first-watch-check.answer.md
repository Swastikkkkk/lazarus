Done. No commit — the task's standing rules say the workflow commits, so the two modified files are left in the working tree.

**What changed**
- `src/rounds.ts`: `runWatch` no longer gives up when its very first check fails. A new private `takeFirstBaseline` helper logs `night.watch.failed` with `watch: 0` and the reason, waits `waitMinutes`, and retries while `hasRoomForWatch()` is true; only when there is no room left does `runWatch` return `{ watches: 0, changes: 0 }`. After a good first check, the loop is untouched.
- `test/rounds.test.ts`: three new tests — first check fails once then works and the watch goes on; checks keep failing until there is no room (returns 0 watches, each failure logged as watch 0 with the `waitMinutes` wait between them); a good first check changes nothing.

**Note on the prompt's expectation**: no existing test asserted the old early return (I checked all of `test/`), so all existing tests pass unchanged. The `night.test.ts` watch tests stay compatible — its all-checks-fail test terminates because the injected `sleep` advances the clock until the room check bites.

**Verification**
- `test/rounds.test.ts`: 35/35 passed.
- Full suite with coverage: 1749 passed, 49 files, 0 skipped, 0 failed.
- `npx tsc --noEmit`: clean.
- Coverage of the touched file `src/rounds.ts`: 100% lines (109/109), 54/55 branches, 22/22 functions.