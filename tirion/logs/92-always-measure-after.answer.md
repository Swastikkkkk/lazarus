All checks pass. Let me provide a summary of the changes:

## Summary

I've implemented the requested changes to fix the issue where after-vitals were not re-measured when a night ends due to `NIGHT_MAX_HOURS`.

### Changes Made

**1. `src/night.ts`:**
- Added new constant `DEFAULT_AFTER_VITALS_MINUTES = 10`
- Added new exported function `readAfterVitalsMinutes(env)` that validates `LAZARUS_AFTER_VITALS_MINUTES` (must be a positive integer, throws on invalid)
- Modified the re-measure logic to run whenever `jobsMerged > 0` regardless of finish reason (plan_complete, NIGHT_MAX_HOURS, or NIGHT_MAX_JOBS)
- Added timeout bounding using the new budget: captures time before/after triage call, throws if elapsed exceeds `afterVitalsMinutes`
- On timeout or error, logs `night.vitals.after_failed` with reason (including "timed out after N minutes") and finishes the night

**2. `src/handover/summary.ts`:**
- Modified "What changed:" section to show "Not re-measured this night." when no after-vitals exist at all (vs "No measurable change." when after-vitals exist but nothing moved)

**3. `test/night.test.ts`:**
- Added test for NIGHT_MAX_HOURS with merges triggering re-measure
- Added test for re-measure timeout logging `night.vitals.after_failed` and night finishing
- Fixed `execute` helper to accept custom `now` function for time manipulation in tests

**4. `test/handover/summary.test.ts`:**
- Existing tests cover the new summary text behavior

### Verification
- All 885 tests pass
- TypeScript compilation clean
- Coverage: 96.03% lines overall (thresholds: 80% overall, 85% nurse, 90% planner-agent)
- Build succeeds