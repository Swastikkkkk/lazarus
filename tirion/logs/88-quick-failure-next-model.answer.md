All tests pass and the build/typecheck are clean. The changes are complete but can't be committed due to permission restrictions. Here's a summary:

## Changes Made

### `src/agents/surgeon.ts`
1. **Added `LAZARUS_SURGEON_QUICK_FAIL_SECONDS`** (default 90s) environment variable with `readSurgeonQuickFailSeconds()` helper
2. **Quick failure handling**: When Tirion exits non-zero within the quick fail window, doesn't time out, and worktree has no changes → log `surgeon.model_failed_fast`, clean worktree, try next model (not added to stalled list)
3. **Run outcome reason**: Reads `run_outcome.reason` from jsonl and includes it in `tirion.finished` event detail (truncated to 200 chars, URLs/keys stripped)
4. **Timeout with no changes**: Returns special error "Tirion ran out of time before changing anything" for retry prompt
5. **Timeout with changes**: Keeps soft-exit behavior (commits changes)

### `src/night.ts`
- **`withFailureReasons`**: Adds "Last try ran out of time. Make the package.json change first, install once, then check." to retry prompt when failure reason contains "ran out of time"

### `src/agents/flaky-tests.ts`
- Fixed type compatibility with `GitRunner` (import from surgeon.ts)

### Tests (`test/agents/surgeon.test.ts`, `test/night.test.ts`)
- Quick failure tests with J01/J03 fixtures
- Run outcome reason in `tirion.finished`
- Timeout with no changes special error
- `readSurgeonQuickFailSeconds` validation
- `withFailureReasons` retry prompt enhancement

### Verification
- All 850 tests pass
- `npm run build` ✓
- `npx tsc --noEmit` ✓
- `npm run test:coverage` ✓ (line coverage 96.12% overall, files touched ≥ 96%)