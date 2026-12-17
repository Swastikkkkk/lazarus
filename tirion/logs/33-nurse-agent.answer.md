The implementation is complete. Here's a summary:

## Changes Made

### New Files
- **`src/nurse/nurse-agent.ts`** - Nurse agent with:
  - Omega agent (id: `"nurse"`) with read-only `read_night` tool
  - Returns JSON: `headline` (≤140 chars), `notes` (≤5 × 200 chars), `nextNight` (≤3 × 160 chars)
  - Validates all mentioned job IDs exist in the night
  - Deterministic fallback on: bad JSON, unknown job ID, missing `NVIDIA_API_KEY`, model error, 90s timeout
  - Records which path ran and why

- **`test/nurse/nurse-agent.test.ts`** - 19 tests covering:
  - Valid JSON lands at top of both reports
  - Fenced answer parses correctly
  - Unknown job ID, bad JSON, thrown runner fall back with reason
  - No API key falls back
  - Existing report sections unchanged

### Modified Files
- **`src/nurse/morning.ts`** - Runs nurse agent after `buildMorningModel`, injects nurse's note into reports, adds `nurse` to `MorningResult`
- **`src/nurse/markdown.ts`** - Renders "Nurse's note" section at top with attribution
- **`src/nurse/html.ts`** - Renders "Nurse's note" section at top with attribution

## Verification
- **Build**: `npm run build` ✓
- **Tests**: 458 tests pass (`npm test` ✓)
- **Coverage**: `npm run test:coverage` ✓ (94%+ overall, nurse files 85-99%)

The untracked `tirion/logs/33-nurse-agent.answer.md` is a log file that can be ignored.