All checks pass. Let me provide a summary:

## Summary of Changes

### Files Modified:
1. **src/agents/triage.ts** - Added SonarQube issues fetching
2. **src/agents/planner.ts** - Updated planner to create per-file, per-type jobs from issues
3. **test/agents/triage.test.ts** - Added tests for `fetchSonarIssues`

### Key Changes:

**Triage (`src/agents/triage.ts`):**
- Added `SonarIssue` interface with type, rule, severity, filePath, line, message
- Updated `SonarResult` to include `issues: readonly SonarIssue[]`
- Added `fetchSonarIssues()` function that:
  - Fetches open issues from `/api/issues/search?componentKeys=<project>&resolved=false&types=CODE_SMELL,BUG,VULNERABILITY&ps=100`
  - Strips the project key prefix from component paths
  - Handles missing line numbers (returns `null`)
  - Caps at 100 issues
  - On failure/malformed response: returns empty list and logs `triage.sonar_issues_failed` event (never logs token)
- Integrated into `buildVitals` to fetch issues after metrics

**Planner (`src/agents/planner.ts`):**
- When `vitals.sonar.issues` is non-empty: replaces the 4 single metric jobs (code smells, vulnerabilities, bugs) with per-file, per-type jobs
- Groups issues by file path and type (CODE_SMELL, VULNERABILITY, BUG)
- Splits files with >5 issues into multiple jobs (max 5 per job)
- Title format: `"Fix N SonarQube <code smells|vulnerabilities|bugs> in <file>"` (singular when N=1)
- Prompt note: one line per issue: `"<rule> line <line or ?>: <message>"`
- Done condition: `"SonarQube reports none of these issues in <file>"`
- Orders jobs by file path, then type
- Security hotspots remain as a single job (unchanged)
- When no issues list: falls back to original single metric jobs

**Tests (`test/agents/triage.test.ts`):**
- Tests for success (prefix stripped, missing line handled)
- Tests for HTTP failure, network failure, malformed JSON, missing issues array (all return empty list + log event)
- Tests for 100-issue cap, unknown type filtering, malformed entry skipping
- Updated existing tests to expect `issues: []` in sonar result

### Verification:
- `npx tsc --noEmit` ✓ (clean)
- `npm test` ✓ (914 tests pass)
- `npm run test:coverage` ✓ (92.35% lines overall, no regressions)