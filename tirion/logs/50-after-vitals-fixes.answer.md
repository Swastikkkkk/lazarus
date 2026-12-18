All tests pass (566), build passes, and coverage is 93.66% lines (above the required 93.5%).

## Summary of changes:

**1. src/night.ts** - Fixed the "after" re-measure block:
- Changed condition from `reason === "plan_complete"` to `counts.jobsMerged > 0 && reason !== "NIGHT_MAX_HOURS"` so it runs when jobs merged and not out of time
- Changed `checkpoints: context.checkpoints` to `checkpoints: undefined` so every step runs again (not skipped by baseline checkpoints)
- Removed the loop that marked "triage-after" checkpoint steps

**2. src/nurse/markdown.ts** - Fixed `toRelativeLink` and made it shared:
- Added `import path from "node:path"`
- Exported `toRelativeLink` function
- Fixed logic: absolute paths are made relative to `process.cwd()` using `path.relative()`, return `null` if outside repo (starts with `..`), use forward slashes, prefix `../../` for in-repo paths; web URLs unchanged

**3. src/nurse/html.ts** - Use shared `toRelativeLink`:
- Import `toRelativeLink` from markdown.ts
- Removed duplicate implementation

**4. test/nurse/report.test.ts** - Updated two tests to expect no link for absolute paths outside the repo (matching new behavior)

**Coverage**: 93.66% lines overall; touched files: night.ts 93.44%, markdown.ts 98.09%, html.ts 98.61%