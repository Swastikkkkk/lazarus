All checks pass. Here's a summary of the changes:

## Changes Made

### `src/night.ts` (+8 -4 lines)
1. Added `CommandRunner` type import from `./agents/triage.js`
2. Added optional `commandRunner?: CommandRunner` to `NightOptions` interface
3. Added required `commandRunner: CommandRunner` to `NightContext` interface
4. Default the runner in context creation: `commandRunner: options.commandRunner ?? runCommand`
5. Use `context.commandRunner` for the install call in `preCheckJob` (line ~317)
6. Use `context.commandRunner` as the `runner` in `doneConditionContext` (line ~333)
7. Added `"already_done"` to the valid statuses array in `storedJobState` so `jobsAlreadyDone` is counted correctly

### `test/night.test.ts` (+77 lines)
Added a new `describe("already-done pre-check")` block with four tests:
1. **audit JSON without elliptic**: surgeon not called, `job.already_done` event fired, `jobsAlreadyDone=1`
2. **audit JSON with elliptic**: surgeon is called (condition not met)
3. **install call returns exitCode 1**: `job.precheck.install_failed` event and surgeon called
4. **job with doneCondition "npm run build exits 0"**: commandRunner never called (not a pre-checkable condition)

## Verification
- **All 563 tests pass** (`npm test`)
- **Build passes** (`npm run build`)
- **Coverage passes** (`npm run test:coverage`)
- Coverage for `src/night.ts`: 93.14% statements, 78.37% branches, 97.67% functions, 93.27% lines