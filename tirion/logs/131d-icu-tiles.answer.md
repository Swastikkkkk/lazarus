Done. Vitals tiles now stack each part on its own line.

**Changed** (`src/nurse/html.ts`, `test/nurse/html.test.ts` only):
- `.tile` → `display: flex; flex-direction: column; gap: 4px`
- `.tile-label`, `.tile-value`, `.tile-change`, `.tile-trend` → `display: block`; `.tile-value` line-height 1.1; new `.tile-change` (12px, #9aa0a6) and `.tile-trend` (12px, weight 500) rules
- New `.monitor h2` rule: color #9aa0a6, `border-bottom: none`
- New test asserts `.tile` has `flex-direction: column` and all four parts have `display: block`

**Verification**: changed tests first (20/20 pass), then `npx tsc --noEmit`, `npm run build`, and `npm run test:coverage` all pass — 1345 tests, 0 skipped, 38 files. Coverage of touched file `src/nurse/html.ts`: 98.91% lines, 100% functions, 80.51% branches (unchanged logic; no threshold risk).