All checks pass. The implementation was already complete in the codebase. Here's a summary:

**What was already implemented:**

1. **`src/agents/triage.ts`**:
   - `AuditDetail.fixAvailable` type includes optional `isDowngrade?: boolean` (line 167-170)
   - `markAuditDowngrades()` pure helper function exported (lines 218-263) - compares declared major version from package.json against fixAvailable major version
   - Audit step reads `package.json` and calls `markAuditDowngrades()` after `parseAudit()` (lines 820-831)

2. **`src/agents/planner.ts`**:
   - Grouped security packages check `isDowngrade` flag and produce "do not downgrade" title (lines 120-135)
   - Solo fallback branch handles downgrade fixes similarly (lines 148-155)

3. **Tests** (`test/agents/triage.test.ts` and `test/agents/planner.test.ts`):
   - `markAuditDowngrades`: downgrade detection, non-downgrade, missing package, garbage input, no mutation, dev/peer/optional deps lookup, unparsable versions, boolean fixAvailable, missing details
   - Planner: grouped downgrade title with "do not downgrade", solo downgrade title, normal fix keeps original title, mixed group triggers warning, boolean/missing isDowngrade treated as normal

**Results:**
- 619 tests pass
- `npx tsc --noEmit` passes (no type errors)
- `npm run build` passes
- `npm run test:coverage` passes (93.4% statements, 82.73% branches, 96.36% functions, 93.53% lines overall; triage.ts 96.64%, planner.ts 96.63%)