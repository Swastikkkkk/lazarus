All changes are verified and all checks pass:

1. **`src/agents/planner.ts`** - Added the no-reformat sentence to both `security` and `deps` entries in `CONCERN_GUIDANCE`
2. **`src/agents/surgeon.ts`** - Raised `DEFAULT_SURGEON_FIRST_ANSWER_SECONDS` from 240 to 420
3. **`test/agents/surgeon.test.ts`** - Updated the test to expect 420 seconds

**Results:**
- 900 tests pass
- Coverage: 92.99% statements, 84.31% branches, 93.31% lines (well above thresholds)
- `npx tsc --noEmit` passes cleanly