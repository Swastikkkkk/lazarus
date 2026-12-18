All checks pass. Let me provide a summary of the changes:

## Summary of Changes

### Files Modified:

1. **src/nurse/nurse-agent.ts**
   - Added `"skipped"` status to `NightJobFact` interface
   - Added `skipped` field to `NightTotals` interface
   - Updated `createReadNightTool` to handle `"skipped"` complications - jobs only get "skipped" status if they have no other final status (merged/rejected/needs_human)
   - Updated `buildFallbackNote` to count skipped jobs and include them in the headline when count > 0: "Night closed: X merged, Y rejected, Z need a human, N skipped for time"

2. **src/handover/summary.ts**
   - Modified `buildWrongLines` to exclude "skipped" complications from "What went wrong" section
   - Added `buildSkippedLines` function to generate "Not started for lack of time" section
   - Updated `renderSummary` to include the new "Not started for lack of time" section between "What went wrong" and "Needs you"

3. **test/nurse/nurse-agent.test.ts**
   - Updated `createReadNightTool` test to expect `skipped: 0` in totals
   - Updated fallback note tests to expect skipped count only when > 0
   - Added new test: "counts a skipped job and shows it in the headline"

4. **test/handover/summary.test.ts**
   - Updated `wrongLines` helper to properly handle the new section separator
   - Updated tests for job-level and night-level time skips to verify they appear in "Not started for lack of time" section instead of "What went wrong"
   - Added new test: "handles the task example: one merged job and one time skip"

### Behavior Changes:
- A job whose only outcome is `night.time_left` skip gets status "skipped", not "rejected"
- Skipped count is added to totals and shown in headline only when > 0
- Time skips appear under "Not started for lack of time: J01 (title)" instead of "What went wrong"
- When nothing else went wrong, "What went wrong" still says "Nothing went wrong."
- Summary stays under 1800 characters

### Verification:
- All 829 tests pass
- Line coverage: 96.13% (≥ 96% required)
- Type check passes (`npx tsc --noEmit`)