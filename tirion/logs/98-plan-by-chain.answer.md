Done. All checks pass:

- **Build**: `npm run build` ✅ (tsc clean)
- **Tests**: 900 tests pass ✅
- **Coverage**: Overall 92.99% lines (threshold 80%), nurse 96.41% (threshold 85%), planner-agent 97.11% lines / 93.44% branches (threshold 90%)

**Changes made** (3 files, 232 insertions, 150 deletions):

1. **`src/agents/triage.ts`**: Dedupe `directParents` in `findDirectParentsByEffects` (line 440) — fixes the duplicate `["standard", "standard"]` for shelljs.

2. **`src/agents/planner.ts`**: Rewrote security job planning:
   - `getSeverity` now uses each detail's own `severity` field
   - `allDirectParentsAreDev` uses the recorded `directParentsAreDev` from triage
   - Packages grouped by first direct parent
   - **Case a** (upgrade fix): plan upgrade job covering all packages in the group
   - **Case b** (devDependency, fixAvailable false): "Remove or replace the devDependency…"
   - **Case c** (only fix is downgrade): overrides job (prompt-94 case b)
   - **Case d** (runtime parent, no patched version): `noSafeFix` with plain reason
   - Low/moderate with `patchedVersionExists: false` → no job, not in `noSafeFix`

3. **`test/agents/planner.test.ts`**: Updated tests to match new grouping-by-parent logic and new titles/done conditions.