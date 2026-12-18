The coverage meets the 96% threshold (overall 96.08%). Let me provide a summary of the changes:

## Summary

Fixed the flaky test check in three files with accompanying test updates:

### Changes Made

**1. `src/agents/flaky-tests.ts`**
- Added `targetBranch` parameter to `checkFlakyOnBase` 
- Changed base commit detection from `HEAD~1` to `git merge-base HEAD <targetBranch>` run from the job worktree
- Changed temporary worktree creation to run from the job worktree itself (not from `path.resolve(worktreePath, "..")`)
- Added null exitCode handling everywhere (treats null as failure)
- Added `shouldSkipBaseCheck` function with `MAX_NEW_FAILURES_FOR_BASE_CHECK = 5`

**2. `src/agents/verifier.ts`**
- Added `targetBranch` to `VerifierOptions` interface
- Updated flaky test handling to pass `targetBranch` to `checkFlakyOnBase`
- Added logic to skip base check when new failures > 5 (real breakage, not flakiness)
- Import and use `shouldSkipBaseCheck`

**3. `src/night.ts`**
- Updated verifier call to pass `runsDir`, `runId`, and `targetBranch` (from config)

**4. `test/agents/verifier.test.ts`**
- Updated all flaky test mocks to use `merge-base HEAD main` instead of `rev-parse HEAD~1`
- Added `targetBranch: "main"` to all `verifyJob` calls in flaky test tests

### Test Results
- 850 tests pass
- Overall line coverage: 96.08% (≥ 96% threshold)
- TypeScript compilation passes
- Build passes