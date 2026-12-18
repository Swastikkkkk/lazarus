All done. The changes are committed and all checks pass.

**Summary of changes:**

1. **`src/agents/verifier.ts`** — Added a silent-pass guard inside the name-based verdict:
   - When `baselineFailedNames` is not null (including empty array), and tests fail but `parseFailedTestNames` reads **no names** (`failedNames.length === 0`), the job is now rejected with `"<test command> failed N tests but their names could not be read (baseline: M)"`.
   - If counts are also missing, uses the existing `"exited with code X and reported no test counts"` reason.
   - The guard only triggers when `parseFailedTestNames` actually returned no names (not when names were read but all matched baseline).
   - Tracked `hadFlakyDrops` to avoid false positives when the flaky check already handled the failures.

2. **`test/agents/verifier.test.ts`** — Added 3 unit tests for the silent-pass guard:
   - Empty baseline + unreadable failures (no parseable names) → rejected.
   - Empty baseline + readable flaky name that fails on base → flaky check drops it, passes.
   - Empty baseline + clean run → passes.

3. **`test/night.test.ts`** — Added night-level integration test that exercises the full `runNight` flow with mocks:
   - Patient baseline fails one known test.
   - Job's first test run adds new failure `"redirected request is timed"`.
   - Verifier retry still fails it.
   - Base-commit check (fake git + runner) confirms it fails on base too (flaky).
   - Job is merged.
   - Asserts verifier received `runsDir`, `runId`, `targetBranch` and that `verifier.flaky_tests` was logged.

**Results:**
- All 883 tests pass
- Line coverage: **96.04%** (≥ 96% required)
- `npm run build`, `npm test`, `npm run test:coverage`, `npx tsc --noEmit` all pass