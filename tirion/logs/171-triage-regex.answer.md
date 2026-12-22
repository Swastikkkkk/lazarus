Done. Summary:

**Changed** (`src/agents/triage.ts`, `test/agents/triage.test.ts` only):
1. `STACK_PATH_TOKEN` regex removed; replaced with `stackPathTokens(line)`, which splits the line once at the excluded characters (whitespace, `( ) [ ] { } , : ; ' "`) via `STACK_PATH_BREAK` (a single-quantifier class) and keeps parts containing `/` or `\`. `testFileInBlock` now iterates those tokens — identical results for every input.
2. `/^\s*actual:\s*(.*)$/` replaced with plain string code: `trimStart` → `startsWith("actual:")` → `slice` → `trim`; lines without `actual:` at the start are still ignored, empty values still skipped.
3. Added 5 tests covering: bracketed path/line/column stack lines, `at:` lines, a Windows backslash path, a line with two paths, a line with no path, and `actual:` with a value / empty / `|-` block. All existing tests untouched.

**Checks** (all pass, no skipped tests):
- `vitest run test/agents/triage.test.ts`: 174/174 passed (after the final edit)
- Full suite with coverage: 49 files, 1751/1751 passed; `npm run build` and `npx tsc --noEmit` clean
- Coverage of the touched file: `src/agents/triage.ts` — 98.23% stmts, 90.54% branch, 100% funcs, 98.28% lines (overall 96.58%, thresholds met)

**Not committed**: the repo's standing rules forbid `git commit`/`git push` in a Tirion run — the workflow commits. `tirion/logs/available-models.txt` shows as modified in `git status`, but that's not my change and is outside the allowed scope, so I left it alone.