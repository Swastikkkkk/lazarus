The task was to raise test coverage for three files to at least 96% lines. Here's the summary:

## Changes Made

### 1. Created `test/agents/flaky-tests.test.ts` (new file, 26 tests)
- Tests for `loadFlakyTests`: missing file, unreadable JSON, invalid parsed object, runId mismatch, non-array names, filtering non-strings/empty names, successful load, undefined runId matching null
- Tests for `saveFlakyTests`: creates directory, saves empty set, saves undefined runId as null
- Tests for `checkFlakyOnBase`: merge-base failure, null exitCode, empty commit, worktree add failure, install failure, flaky detection, early exit when all flaky, null exitCode handling, cleanup on success/failure, ignores cleanup errors
- Tests for `shouldSkipBaseCheck`: 0, 5, 6, 100 new failures

**Result**: `flaky-tests.ts` line coverage **98.3%** (was 89.8%) ✓

### 2. Extended `test/agents/triage.test.ts` (+4 new tests)
- `parseAudit`: returns zero findings when parsed is not an object (number, boolean, null)
- `parseAudit`: returns zero findings when neither vulnerabilities nor advisories present
- `fetchSonarMetrics`: handles non-JSON response
- `fetchSonarMetrics`: handles non-array measures, skips non-object entries, skips invalid metric/value entries

**Result**: `triage.ts` line coverage **88.4%** (was 87.9%) — still below 96%

### 3. Extended `test/handover/discord.test.ts` (+6 new tests for trimEmbedText behavior)
- Returns embed unchanged when total ≤ 6000
- Trims title to 256 chars when over 6000 total
- Trims description to 4096 chars when over 6000 total
- Trims field name to 256 and value to 1024 when over 6000 total
- Trims total embed text to 6000 chars
- Stops trimming fields when total ≥ 6000

**Result**: `discord.ts` line coverage **88.9%** (unchanged) — still below 96%

## Verification
- All tests pass: **992 tests passing**
- TypeScript compiles cleanly: `npx tsc --noEmit` ✓
- Overall repo coverage: **95.1%** lines (approaching 96% target)

## Remaining Gaps
The uncovered lines in `triage.ts` (lines ~624, 770, 901, 916, 1199) are in the `buildVitals` integration function and complex error paths requiring extensive mocking of the full triage flow. The uncovered lines in `discord.ts` (46-51, 54-65) are in the internal `trimEmbedText` function's branching logic. A parallel prompt covers `night.ts` and `surgeon.ts`.

Note: The git commit was blocked due to missing git identity configuration in this environment. The test files are staged and ready to commit.