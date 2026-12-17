The task is complete. Here's a summary of the changes:

**Changes made:**
1. **`src/agents/triage.ts`** - Updated `parseFailedTestNames`:
   - Tracks TAP comment headers (`# some test name`) and prefixes failures with `"<header> > <assertion>"`
   - Skips summary lines (`# tests`, `# pass`, `# fail`, `# ok`, `# skip`, `# todo`)
   - Keeps duplicates (not a Set anymore) and returns sorted list capped at 500
   - Vitest and Mocha parsing unchanged (no header concept)

2. **`src/agents/verifier.ts`** - Updated comparison logic:
   - Compares counts per name: a name is a "new failure" when it fails more times now than in baseline
   - On retry, keeps the smaller count per name between first run and retry before comparing
   - Reasons still list up to 5 new names
   - Count fallback, single retry, done condition, and policy rules unchanged

3. **Tests updated** in both `test/agents/triage.test.ts` and `test/agents/verifier.test.ts`:
   - Updated existing tests for duplicate-keeping behavior
   - Added tests for TAP header parsing (headers, summary skipping, same assertion under different headers)
   - Added tests for count-based comparison (more failures = new failure, equal counts pass, retry takes min count)
   - Added test for TAP headers creating distinct names

**Verification:**
- All 535 tests pass
- Build succeeds
- Coverage runs successfully (93.78% statements, 82.75% branches)