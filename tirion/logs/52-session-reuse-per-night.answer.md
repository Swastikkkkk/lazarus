All changes have been implemented and all tests pass. Let me provide a summary:

## Summary of Changes

### 1. `src/agents/surgeon.ts`
- Added `runId` parameter to `ExecuteTirionOptions` interface
- Modified `executeTirion` to pass `runId` to `reusableSuccessfulSession` and include it in session metadata as `lazarusRunId`
- Updated `reusableSuccessfulSession` to:
  - Accept optional `runId` parameter
  - Return `undefined` immediately if no `runId` is provided (prevents reuse across different nights)
  - Filter sessions by `lazarusRunId` matching the provided `runId`

### 2. `src/night.ts`
- Modified `runNight` to use `LAZARUS_RUN_ID` environment variable (trimmed) as the default `runId` when set and not empty, falling back to the date-based format `night-<date>`
- Explicit `options.runId` still takes precedence

### 3. `test/agents/surgeon.test.ts`
Added three new tests:
- **Reuses session only when runId matches**: Same `runId` → reuse; different `runId` → fresh run
- **Does not reuse session when runId differs**: Separate checkpoints with different `runId` values result in separate Tirion executions
- **Does not reuse session that has no lazarusRunId**: Session created without `runId` is never reused, even when a later run has a `runId`

### 4. `test/night.test.ts`
Added two new tests:
- **Uses LAZARUS_RUN_ID env var as default runId**: When `LAZARUS_RUN_ID="night-42"` is set, the `night.started` event has `runId: "night-42"`
- **Explicit options.runId overrides LAZARUS_RUN_ID**: Explicit `runId` option takes precedence over the environment variable

### Test Results
- All 581 tests pass
- Build succeeds
- Coverage runs successfully

The fix ensures that a new night's job (e.g., J01 attempt 1) will not incorrectly reuse an old night's session, because:
1. Sessions are now tagged with `lazarusRunId` 
2. `reusableSuccessfulSession` only returns a session when the current run's `runId` matches the session's `lazarusRunId`
3. Without a `runId`, no session is ever reused
4. Each night gets a unique `runId` (either from `LAZARUS_RUN_ID` env var or the date-based default)