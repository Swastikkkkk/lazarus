All tests pass and the build succeeds. Coverage is maintained at 91.1% lines for gate.ts (93.36% overall).

Let me provide a summary of the changes:

## Summary

### Changes Made

**src/agents/gate.ts** (approx. 120 lines added/modified):
1. **Fail-fast on 4xx errors** in `pollQualityGate` and new `pollCeTask` function - HTTP 4xx (except 429) now immediately returns `ERROR_HTTP` with the error message from the JSON body's `errors[0].msg`
2. **CE task polling** - After successful `sonar-scanner` exit (0), reads `ceTaskId` from `.scannerwork/report-task.txt` and polls `/api/ce/task` until status is `SUCCESS`, `FAILED`, or `CANCELED`
3. **Analysis ID polling** - On CE task `SUCCESS`, uses the returned `analysisId` to query `/api/qualitygates/project_status?analysisId=<id>` instead of projectKey+branch
4. **CE_FAILED status** - If CE task fails or is canceled, returns `CE_FAILED` with the task's errorMessage
5. **GateResult extended** - Added `ceTaskId` and `analysisId` fields (string | null) that propagate through to the checkpoint

**test/agents/gate.test.ts** (141 lines added):
- New tests for:
  - 4xx error fails fast with error message
  - 5xx retries then succeeds
  - CE task polling → quality gate by analysisId when report-task.txt exists
  - CE_FAILED when CE task fails
  - Fallback to branch-based polling when report-task.txt is missing

### Verification
- ✅ Build passes (`npm run build`)
- ✅ All 509 tests pass (`npm test`)
- ✅ Coverage maintained (`npm run test:coverage` - 91.1% lines for gate.ts, 93.36% overall)