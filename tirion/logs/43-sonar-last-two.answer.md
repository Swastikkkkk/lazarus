All checks pass. Let me provide a summary:

## Summary

Fixed two SonarQube reliability issues:

### 1. `typescript:S8786` in `parseFailedTestNames` (src/agents/triage.ts)
- **Problem**: The regex `/^\d+\)\s+(.+)$/` could backtrack catastrophically
- **Fix**: Replaced with plain string operations - find the first `)` after leading digits, verify everything before it is digits and the next character is whitespace, then take the rest trimmed

### 2. `typescript:S3923` in `runRestoreScan` (src/agents/gate.ts)
- **Problem**: `...(analysisId ? {} : {})` had identical branches - a real bug where the restore scan was querying the main branch status instead of the analysis it just sent
- **Fix**: Changed to `...(analysisId ? { analysisId } : {})` so when an analysisId exists, it's passed to `pollQualityGate`

### Test Added
- Added test: "main mode, restore scan polls quality gate by analysisId from report-task.txt" - verifies the restore scan queries `project_status?analysisId=<id>` when report-task.txt provides a ceTaskId

### Results
- **Build**: ✅ passes
- **Tests**: 552 passed (48 in triage, 63 in gate)
- **Coverage**: 93.49% statements (no regression)