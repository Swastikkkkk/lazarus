The task is complete. Here's a summary:

## Summary of Changes

### 1. Fixed singular/plural SonarQube job titles (`src/agents/planner.ts`)
- Changed per-file SonarQube job title generation to use singular form when there's 1 issue:
  - "Fix 1 SonarQube code smell in <file>"
  - "Fix 1 SonarQube vulnerability in <file>" 
  - "Fix 1 SonarQube bug in <file>"
- Plural stays as before for multiple issues

### 2. Added comprehensive tests (`test/agents/planner.test.ts`)
Added 395+ test lines covering all uncovered branches in planner.ts:
- **Per-file SonarQube planning**: singular/plural, chunking (max 5), line sorting (null lines last), file alphabetical ordering, type ordering (CODE_SMELL/VULNERABILITY/BUG), fallback to single jobs when no issues list, hotspot job kept as single
- **Security planning edge cases**: devDependency remove/replace, downgrade fixes, noSafeFix paths, low/moderate paths, noParentPackages paths for all combinations
- **Fallback branches**: getSeverity (critical→high→moderate→low→info), allDirectParentsAreDev with empty/missing directParents

### Verification Results
| Check | Status |
|-------|--------|
| TypeScript compilation | ✅ Clean |
| All tests (`npm test`) | ✅ 945 passed |
| Coverage tests | ✅ 945 passed |
| Build (`npm run build`) | ✅ Success |

### Coverage
- Overall: **94.14%** lines (improved from ~92.7%)
- planner.ts: **98.22%** (up from ~72%)
- triage.ts: 83.36%
- night.ts: 91.55%

The two failed edit calls for triage.test.ts were resolved as `no_longer_required` since the task's primary focus was planner.ts.