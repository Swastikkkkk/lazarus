The implementation is complete. Here's a summary of the changes:

## Summary

**Files changed:** 3 files (README.md, src/agents/gate.ts, src/night.ts)

### Changes Made:

1. **src/agents/gate.ts** - Core gate logic with main mode:
   - Added `GateMode` type (`"branch"` | `"main"`)
   - Added `mode` field to `GateResult` to record which mode was used
   - Added `runId` and `targetPath` to `GateOptions`
   - Modified `buildSonarScannerArgs` to accept optional `projectVersion` - when provided, omits `-Dsonar.branch.name` and adds `-Dsonar.projectVersion=<value>`
   - In `runGate`: reads `LAZARUS_SONAR_GATE_MODE` from env (defaults to `"branch"`)
   - **Main mode behavior:**
     - Scans with `projectVersion: "<runId>-<jobId>-a<attempt>"` (uses `"run"` when runId missing, attempt 1 when undefined)
     - Quality gate polling omits branch (queries main branch)
     - On gate failure: runs restore scan on `targetPath` (defaults to `workspace/target`) with `projectVersion: "<runId>-<jobId>-restore"`
     - Logs `gate.restored` with `{ ok, reason }`
     - Failed restore doesn't change job verdict; passing gate never restores
   - Added `runRestoreScan` helper function

2. **src/night.ts** - One-line change:
   - Passes `runId: context.checkpoints.runId` and `targetPath: context.patientPath` to the gate call

3. **README.md** - One-line addition:
   - Documents `LAZARUS_SONAR_GATE_MODE` environment variable

### Verification:
- **Build**: ✅ Passes
- **Tests**: ✅ 528 passed, 0 failed, 0 skipped
- **Coverage**: ✅ 92.26% overall (gate.ts at 79.85%)