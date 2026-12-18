All changes are verified and complete. The modifications add support for optional `sources` and `tests` parameters in the Sonar scanner configuration:

**Changes made:**

1. **`src/agents/gate.ts`** - Three modifications:
   - `buildSonarScannerArgs`: Added optional `sources` and `tests` parameters; when set and non-blank after trim, pushes `-Dsonar.sources=<value>` and `-Dsonar.tests=<value>` right after the organization arg.
   - `runGate`: Reads `LAZARUS_SONAR_SOURCES` and `LAZARUS_SONAR_TESTS` from env (trimmed, blank means unset) and passes them to `buildSonarScannerArgs`.
   - `runRestoreScan`: Reads the same two env vars and passes them to its `buildSonarScannerArgs` call, so the restore scan measures the same scope as the job scan.

2. **`test/agents/gate.test.ts`** - Added tests for:
   - `buildSonarScannerArgs` with sources/tests provided, omitted, and blank.
   - `runGate` with env vars set, unset, and blank.
   - `runGate` main mode with failing gate triggering restore scan — verifies restore scan also gets both args.

**Verification:**
- All 597 tests pass
- `npx tsc --noEmit` passes
- `npm run build` passes
- `npm run test:coverage` passes with 93.39% overall coverage (gate.ts: 91.66% statements, 91.83% lines)