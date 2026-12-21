Done. Everything passes; no commit is made per the run rules (the workflow commits, and the prompt forbids `git commit`/`git push`).

**What changed** (2 new files only):
- `src/nurse/monitor-svg.ts` — pure functions over `MonitorModel` from `src/nurse/monitor.ts`, escaping via `escapeHtml` from `src/nurse/html.ts`:
  - `tracePath(beats)`: `"M 0 110 … L 1000 110"` path; per non-handover beat at `offset*1000`, shifted so each shape starts ≥24 units after the previous, capped at x=990; merged spike (to y=25/135), `no_safe_fix` dip (98), `needs_human` dip (128); coordinates rounded to 1 decimal.
  - `monitorSvg(monitor)`: the `<svg class="monitor-svg" viewBox="0 0 1000 180" preserveAspectRatio="none" width="100%" height="180">` shell, `#8fd6a6` trace path, dashed `#5b6166` line + "handover" label per handover, escaped job-id labels at y=172 (`#9aa0a6`, font-size 11).
  - `monitorTiles(monitor)`: `.monitor-tiles` with a `.tile` per tile — label, value, and `tile-change`/`tile-trend` spans when before/after exist; all text escaped.
- `test/nurse/monitor-svg.test.ts` — 12 tests covering every spec case: empty trace is exactly `M 0 110 L 1000 110`; two merged beats → two `25` spikes; 128 dip; same-offset beats 24 apart (merged+merged and merged+needs_human); x=990 cap; handover = dashed line + word, no shape; `<b>` escaped; tiles render label/value/change/trend (plus escaping, label fallback, and a no-red check).

**Checks run:** `npx vitest run test/nurse/monitor-svg.test.ts` first (12/12), then `npm run build`, `npx tsc --noEmit`, `npm test` (38 files, **1333 tests passed**, none skipped), and `npm run test:coverage` — all green. Coverage of the touched file: **`monitor-svg.ts` 100%** lines/branches/functions/statements; overall 96.68% lines. Nothing remains.