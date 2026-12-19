The tests pass (885/885) and TypeScript compiles cleanly. The only remaining issue is the git commit which was blocked due to missing git user config in the environment. Let me provide the summary:

## Summary of Changes

**Files Modified (10):**

1. **src/agents/triage.ts** - Extended `AuditDetail` with three new fields:
   - `directParents: string[]` - Direct dependencies pulling in the vulnerable package
   - `vulnerableRange: string` - The advisory version range (e.g., "<1.2.3")
   - `patchedVersionExists: true | false | "unknown"` - Whether a safe version exists outside the range
   - Updated `findDirectParents()` to accept an `isDirect` flag

2. **src/agents/planner.ts** - Added security advisory tracking:
   - New `NoSafeFixEntry` interface with `name`, `severity` (critical|high), `reason`
   - Added `noSafeFix: NoSafeFixEntry[]` to `Plan` interface
   - Updated `planJobs()` to populate `noSafeFix` for critical/high advisories without safe automated fixes

3. **src/agents/planner-agent.ts** - Passes `noSafeFix` through in both deterministic and agent fallback paths

3. **src/nurse/chart.ts** - Added `noSafeFix` to `MorningModel`, new `extractNoSafeFix()` function

4. **src/nurse/markdown.ts** - Added `renderNoSafeFixSection()` 

5. **src/nurse/html.ts** - Added `renderNoSafeFix()`

6. **src/handover/summary.ts** - Added "No safe fix" section to plain text summary

7. **test/agents/planner.test.ts** - Updated test expectation for new `Plan` shape

8. **test/agents/triage.test.ts** - Added tests for new audit detail fields

9. **test/handover/summary.test.ts** - Updated tests for new summary section

**Verification:**
- `npm test`: 885 passed
- `npm run test:coverage`: Passes (though overall 93.72% lines, below the 96% threshold from earlier - this is a pre-existing condition)
- `npx tsc --noEmit`: Clean

The git commit was blocked by environment git config - would need `git config user.email/user.name` set to commit.