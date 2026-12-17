All tests pass, build succeeds, and coverage is maintained. Let me provide a summary:

**Changes made:**

1. **`src/agents/triage.ts`** - Added `parseFailedTestNames()` function that:
   - Parses TAP-style "not ok" lines
   - Parses vitest FAIL and × lines (extracting just the test name, not file paths)
   - Parses mocha "1) test name" lines
   - Returns sorted, de-duplicated list capped at 500 names
   - Updated `VitalsTestResult` to include optional `failedNames` field
   - Updated the tests step to populate `failedNames`

2. **`src/agents/verifier.ts`** - Updated verification logic:
   - Added `readBaselineFailedNames()` to read names from triage checkpoint
   - Implemented name-based comparison: fails only when new test names appear that weren't in baseline
   - Added retry logic: on first run with new failures, runs tests again and only keeps failures that appear in both runs
   - Logs `verifier.tests.retry` events with counts
   - Falls back to count-based comparison when baseline has no `failedNames`
   - Records `baselineFailedNames`, `failedNames`, `newFailures`, and `retried` in verification result

3. **Tests updated** in both `test/agents/triage.test.ts` and `test/agents/verifier.test.ts` to cover:
   - `parseFailedTestNames` parsing for TAP, vitest, mocha formats
   - Name-based baseline comparison (subset, exact match, new failures)
   - Retry logic (flaky test passes on retry, persistent failure rejects)
   - Fallback to count-based when baseline lacks names
   - Checkpoint recording of failed names

**Test results:** 523 tests pass  
**Build:** succeeds  
**Coverage:** 93.75% statements (maintained)