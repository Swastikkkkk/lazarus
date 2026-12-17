The changes are complete. Let me provide a summary:

**Summary of changes:**

1. **`src/agents/gate.ts`** (11 lines changed):
   - Modified `buildSonarScannerArgs` to include both `-Dsonar.branch.name` and `-Dsonar.projectVersion` when both are provided (instead of mutually exclusive)
   - In `runGate`, when in main mode, pass `TARGET_BRANCH` (trimmed, default "main") as the branch name alongside `projectVersion`
   - In `runRestoreScan`, similarly use `TARGET_BRANCH` (default "main") as the branch name

2. **`test/agents/gate.test.ts`** (31 lines changed):
   - Updated existing main mode test to expect both `-Dsonar.branch.name=main` and `-Dsonar.projectVersion`
   - Added new test: "main mode with TARGET_BRANCH unset defaults to main"
   - Updated restore scan test to expect `-Dsonar.branch.name=main`
   - Updated `buildSonarScannerArgs` unit test to expect both branch and projectVersion when both are provided

**Verification:**
- Build: ✅ passes
- Tests: ✅ 559/559 pass (64 gate tests)
- Coverage: ✅ maintained (gate.ts at 91.6%)
- Diff size: 52 lines (under 60 line limit)