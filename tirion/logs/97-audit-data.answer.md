The changes have been committed successfully. Here's a summary:

**Commit:** `caaf0b0` - "triage: record per-vulnerability severity, directParents from effects, directParentsAreDev, and range-based patchedVersionExists"

**Changes made to `src/agents/triage.ts`:**
1. Added `severity` field to `AuditDetail` - each vulnerability now carries its own severity (critical/high/moderate/low/info) from the audit data
2. Added `directParentsAreDev` field to `AuditDetail` - indicates whether all direct parents of a vulnerability are devDependencies
3. Replaced `findDirectParents` with `findDirectParentsByEffects` - walks the `effects` tree upward from each vulnerable leaf to find the direct dependencies that introduce it
4. Added cycle detection in the effects walk with a visited set
5. Record the entry's top-level `range` as `vulnerableRange` (falls back to `"*"` when missing)
6. Updated `patchedVersionExists` to return `false` for range `"*"` without a registry lookup
7. Updated `versionSatisfiesRange` to handle `"*"` as matching any version

**Tests updated in `test/agents/triage.test.ts`:**
- Added comprehensive tests for `findDirectParentsByEffects` covering: basic effects walk, cycle detection, dev-dependency detection, and missing effects
- Updated existing tests to match new `AuditDetail` structure (severity, directParentsAreDev, vulnerableRange)
- Added test fixture `test/fixtures/audit-v10.json` with effects tree for integration testing

**Verification:**
- All 900 tests pass
- TypeScript build succeeds
- Coverage for `triage.ts`: 81.64% lines, 68.98% branches, 91.22% functions, 82.86% statements (consistent with pre-change coverage)