The implementation is complete. Here's a summary:

## Changes Made

### `src/night.ts`
1. **Added `DEFAULT_VERIFY_MARGIN_MINUTES = 8`** constant for the verification margin
2. **Added exported `readVerifyMarginMinutes(env)` function** - reads `LAZARUS_VERIFY_MARGIN_MINUTES` with validation (defaults to 8 for unset/invalid/negative/non-integer values)
3. **Time-aware night planning in `runNight`:**
   - Calculates deadline from `startedAt + NIGHT_MAX_HOURS`
   - Computes `needMinutes = surgeonTimeoutMinutes + verifyMarginMinutes`
   - Before starting a new job: checks if at least `needMinutes` remain before deadline; if not, logs `night.time_left` event and stops with `NIGHT_MAX_HOURS`
   - After job completes: detects if job was marked `needs_human` due to no time for retry, stops night with `NIGHT_MAX_HOURS`
   - Skips "after vitals" re-measurement when night ends due to `NIGHT_MAX_HOURS`
4. **Retry time check in `runPlannedJob`:**
   - Before attempt 2: checks if enough time remains for surgeon + margin
   - If not, marks job `needs_human` with extra reason `"no time left for a retry"` and logs `night.time_left`

### `test/night.test.ts`
- Added 6 tests for `readVerifyMarginMinutes` (unset, empty, non-numeric, negative, non-integer, valid)
- Updated 2 existing NIGHT_MAX_HOURS tests to set `LAZARUS_SURGEON_TIMEOUT_MINUTES=50` so they work with the new time-aware logic

## Results
- **772 tests pass** (all pass)
- **Coverage: 95.99%** (improved from 95.87%)
- **Build passes** (`npm run build`)
- **TypeScript passes** (`npx tsc --noEmit`)