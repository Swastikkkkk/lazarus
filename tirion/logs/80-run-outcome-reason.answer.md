Done. Only `src/agents/surgeon.ts` and `test/agents/surgeon.test.ts` changed.

**What changed**
- `readRunOutcomeReason` now reads the reason from `parsed.data.outcome.reason` (the real Tirion shape, confirmed against actual `runs/*.jsonl` lines), keeps the last `run_outcome` line, and returns `null` when the file is missing or that line carries no reason. Parsing is typed via `unknown` + `Record<string, unknown>` guards (the codebase's existing pattern in `src/nurse/events.ts`) — no `any`.
- Tests: both jsonl fixtures updated to the real shape (`{"type":"run_outcome","data":{"outcome":{...}},"ts_unix_ms":...}`), plus one new test — a `run_outcome` line with no reason (the real `{"status":"completed"}` form) expects `reason: null`.

**Verification** (all passing, nothing skipped)
- `test/agents/surgeon.test.ts` first: 51/51
- `npm run test:coverage`: full suite 766 tests, 25 files, 0 skipped, thresholds met
- `npm test`: 766/766 · `npm run build` ✓ · `npx tsc --noEmit` ✓

**Coverage of touched file**: `src/agents/surgeon.ts` — 90.5% lines / 90.1% stmts / 76.7% branches. All new helper lines are covered; the only nearby uncovered line (949, the file-unreadable catch) predates this change.