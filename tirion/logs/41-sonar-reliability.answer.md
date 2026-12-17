All checks pass. Here's a summary of the changes:

**Fixed 6 SonarQube reliability issues:**

1. **`src/agents/triage.ts` - `parseFailedTestNames` function:**
   - Rewrote 3 regex patterns to avoid super-linear backtracking (typescript:S8786):
     - TAP pattern: Uses `startsWith("not ok ")` + simple `/^\d+/` for number parsing
     - vitest pattern: Uses `startsWith("FAIL ")` and `trimStart()` + prefix checks for `×`/`✕`
     - mocha pattern: Uses `trimStart()` then `/^\d+\)\s+(.+)$/`
   - Fixed sort: `names.sort()` → `names.sort((a, b) => a.localeCompare(b))` (typescript:S2871)

2. **`src/agents/verifier.ts`:**
   - Line 250: `failedNames.sort()` → `failedNames.sort((a, b) => a.localeCompare(b))`
   - Line 710: `.sort()` → `.sort((a, b) => a.localeCompare(b))`

**Results:**
- All 540 tests pass
- Build succeeds (`npm run build`)
- Coverage maintained at 92.34% statements (no regression)
- No NOSONAR suppressions or exclusions added
- Under 60 lines of change