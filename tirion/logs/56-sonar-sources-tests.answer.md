All tests pass and the build completes successfully. Here's a summary of the changes:

## Changes Made

### `src/agents/gate.ts`
1. **`buildSonarScannerArgs`** - Added two optional parameters:
   - `sources?: string` - When set and not blank after trim, adds `-Dsonar.sources=<value>`
   - `tests?: string` - When set and not blank after trim, adds `-Dsonar.tests=<value>`
   - Both args are inserted right after the organization arg

2. **`runGate`** - Reads `LAZARUS_SONAR_SOURCES` and `LAZARUS_SONAR_TESTS` from env (trimmed, blank means unset) and passes them to `buildSonarScannerArgs`

3. **`runRestoreScan`** - Same env vars read and passed to its `buildSonarScannerArgs` call, so the restore scan measures the same scope as the job scan

### `test/agents/gate.test.ts`
Added tests covering:
- `buildSonarScannerArgs` with both sources and tests (position check after org arg)
- `buildSonarScannerArgs` with blank values (no args added, result equals base)
- `buildSonarScannerArgs` with only one of sources/tests
- `runGate` with `LAZARUS_SONAR_SOURCES` and `LAZARUS_SONAR_TESTS` in env (both args passed)
- `runGate` without them (neither arg passed)
- `runGate` with blank values (neither arg passed)
- `runGate` main mode restore scan with both env vars (both initial and restore calls get the args)

## Test Results
- **598 tests passed** (including 7 new tests in gate.test.ts)
- **Build passes** (`npm run build`)
- **TypeScript check passes** (`npx tsc --noEmit`)
- **Coverage**: gate.ts at 91.83% line coverage