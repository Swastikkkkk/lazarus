All checks pass. Here's the summary:

**Changes made:**
- Added 3 tests to `test/agents/planner.test.ts` covering the security seed grouping behavior:
  1. **Two transitive packages with same fixAvailable** (`karma@6.4.4`) merge into one job naming both packages
  2. **Six packages sharing one fix** produces a title ending with `"and 1 more"` exactly as the code writes it
  3. **Two transitive packages with different fixAvailable** (`karma@6.4.4` vs `karma@6.4.5`) stay as two separate jobs

**Results:**
- Planner tests: 31 passed (was 28, +3 new)
- Full suite: 562 passed
- Build: passes
- Coverage: 92.92% overall, `planner.ts` at 99.12%