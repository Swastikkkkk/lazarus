The implementation is complete. All tests pass (905 tests), the build is clean, and coverage thresholds are met. Let me provide a summary:

## Summary

Implemented the **second pass** feature in `src/night.ts` as specified in the prompt:

### Changes to `src/night.ts`:
1. **Added `lastRejectionStage` field** to `StoredJobState` interface to track which stage (surgeon, policy, verification, gate, merge) last rejected a job.

2. **Capture rejection stage** in `runPlannedJob` when marking jobs as `needs_human` - now stores the failure stage from the attempt outcome.

3. **Second pass logic** after the main job loop:
   - Finds all jobs with status `needs_human` whose `lastRejectionStage` is `"surgeon"` or `"policy"`
   - Logs `night.second_pass.started` with the list of jobs
   - Retries each job through the normal attempt path (`runPlannedJob`) with failure reasons in the prompt
   - Uses the next model in `LAZARUS_SURGEON_MODELS` (handled by the Surgeon's existing model rotation)
   - Respects the same time budget rule as the main loop (`surgeonTimeoutMinutes + verifyMarginMinutes`)
   - Logs `night.second_pass.finished` with counts: `merged`, `stillNeedsHuman`, `skippedForTime`
   - Jobs that merge count as merged in the night summary and leave `needs_human`
   - Jobs that fail again stay `needs_human` with new reasons
   - Stops under the same time rule; remaining jobs counted as `skippedForTime`
   - Jobs rejected at verification or gate are **not** retried

4. **After-vitals re-measure** still runs after the second pass (existing logic unchanged).

### Changes to `test/night.test.ts`:
Added 5 comprehensive tests in a new `"second pass"` describe block:
- Retries surgeon/policy failures, merges one, leaves another needs_human
- Does not retry verification/gate failures
- Stops second pass when time runs short
- Uses normal attempt path with failure reasons in prompt
- After-vitals re-measure still runs after second pass

All 905 tests pass, TypeScript compiles cleanly, and coverage thresholds are maintained.