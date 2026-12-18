All tests pass (613), TypeScript check passes, build passes, and coverage passes. The uncovered lines are pre-existing code paths not related to my changes, or edge cases in fallback branches.

Let me provide a summary of the changes made:

## Summary

I implemented the fix for the npm audit downgrade issue by making changes to four files:

### 1. `src/agents/triage.ts`
- Added optional `isDowngrade?: boolean` to the `AuditDetail.fixAvailable` object type
- Added `firstNumber()` helper to extract the first numeric segment from version strings
- Added exported `markAuditDowngrades(audit, packageJson)` function that:
  - Looks up each fixAvailable package name in package.json's dependencies, devDependencies, peerDependencies, and optionalDependencies
  - Compares the declared major version with the fixAvailable major version
  - Sets `isDowngrade: true` when the declared major is greater than the fix major
  - Returns a new AuditResult without mutating the input
- In the audit triage step, reads package.json and passes it through `markAuditDowngrades`

### 2. `src/agents/planner.ts`
- Modified the grouped security job title to include "(npm audit suggests X.Y.Z, an older major, so do not downgrade)" when any package in the group has `isDowngrade: true`
- Modified the solo package fallback branch to use the same downgrade-aware title

### 3. `test/agents/triage.test.ts`
- Added 12 tests for `markAuditDowngrades` covering:
  - nyc ^14.1.1 with fix 3.1.0 → downgrade
  - karma ^3.0.0 with fix 6.4.4 → not downgrade
  - Missing package → not downgrade
  - Garbage packageJson (null, string, array) → no mutation
  - Input object not mutated
  - Lookup in devDependencies/peerDependencies/optionalDependencies
  - Unparsable versions handled gracefully
  - Boolean fixAvailable handled without crashing
  - Missing details handled gracefully

### 4. `test/agents/planner.test.ts`
- Added 5 tests for downgrade fixAvailable handling:
  - Grouped transitive packages with downgrade fix get "do not downgrade" title
  - Solo transitive package with downgrade fix gets "do not downgrade" title
  - Normal fixAvailable keeps today's title
  - Mixed group (any isDowngrade triggers warning)
  - Missing isDowngrade treated as normal

All 613 tests pass, `npx tsc --noEmit` passes, `npm run build` passes, and `npm run test:coverage` passes with 93.35% overall statement coverage.