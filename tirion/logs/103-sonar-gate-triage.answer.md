All checks pass. Here's a summary of the changes:

**Changes made:**

1. **`src/agents/triage.ts`** - Fixed 9 SonarQube issues:
   - **TypeScript:S9383 (5 occurrences)** - Added `await` to all 5 `logger?.log(...)` calls in `fetchSonarIssues` (lines 944, 970, 974, 981, 986) so failure events are written before the function returns
   - **TypeScript:S8786 (4 occurrences)** - Replaced backtracking-prone regexes in `parseVersionRange`:
     - Line 490: `/\s*\|\|\s*/` → `split("||").map(s => s.trim())`
     - Lines 500-501: `/^([<>=!]+)(.+)$/` → `/^([<>=!]+)([^<>=!].*)$/` (non-overlapping groups)

2. **`test/agents/triage.test.ts`** - Added tests:
   - 7 new tests for `parseVersionRange` covering: `*`, `""`, `<=2.5.5`, `>=3.0.0`, `>=1.0.0 <2.0.0`, `<1.2.3 || >=2.0.0`, and prerelease versions
   - 1 new test verifying failure event is logged before `fetchSonarIssues` resolves on network error

**Results:**
- All 922 tests pass
- Coverage: 92.77% lines, 84.32% branches (meets thresholds)
- `npx tsc --noEmit`: clean