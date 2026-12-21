Done. The heartbeat path can no longer draw backwards.

**What changed**

- `src/nurse/monitor-svg.ts` — `laidOut` now works with shape edges instead of starts: a merged shape spans x−12…x+18, `no_safe_fix`/`needs_human` span x−6…x+6. Each shape is moved right until its left edge is at least `MIN_EDGE_GAP` (6) units after the previous shape's right edge, then x is capped so the right edge stays ≤ `RIGHT_EDGE_LIMIT` (994). Handover lines keep their old cap. Since every shape's x-run increases internally and each shape starts after the previous one ends, every x in the path is ≥ the one before it.
- `test/nurse/monitor-svg.test.ts` — updated the two tests that encoded the old behaviour (same-offset spacing 24→36 units, cap 990→994 right edge) and added the three requested cases: night 6's seven beats at offsets 0.05, 0.07, 0.07, 0.10, 0.10, 0.17, 0.17 produce a path whose x values never decrease; two merged beats at the same offset land 36 units apart (300/336); a beat at offset 1 stays inside 1000 (merged spike at 976, dip right edge at 994).

**Checks**

- `npx vitest run test/nurse/monitor-svg.test.ts`: 13/13 passed.
- `npm run build`, `npx tsc --noEmit`, `npm run test:coverage`: all exit 0 — 38 files, **1345 tests passed, 0 skipped**.
- Coverage of the touched file: `src/nurse/monitor-svg.ts` at **100%** statements, branches, functions and lines.

No commits made, per the standing rules.