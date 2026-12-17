Done — wrapping up before the limit. **No commit made**: the standing rules say "Do not run git commit or git push. The workflow commits," so the two uncommitted paths (my new test file plus the harness answer file) are left for the workflow.

## What changed

**One new test file: `test/nurse/coverage-branches.test.ts`** (10 tests, fixtures/mocks only — no source behaviour changed, no exclusions, no ignore comments, no skipped tests):

- **`src/nurse/timeline.ts`** (62.6% → **99.3%** branches): `describeEvent` fallbacks for every event kind — missing `step`/`error`/`title`/`branch`/`status`/`stage`/`attempts`/`commitSha` fields, `plan.ready` with/without `droppedCount`, all `tirionResult` paths (timeout without duration, `promptedForInput`, non-zero exit, plain finish), `tests.result` passed/failed/missing-detail/missing-exitCode, `triageSummary` with non-object detail and malformed counts, unknown-event compact detail (empty, >120-char truncation), `clockTime` unparseable input.
- **`src/nurse/events.ts`** (84.9% → **100%**): non-string `ts`/`agent`/`event` lines skipped, optional `detail`, `detailString/Number/Boolean/StringArray` on non-object detail, `nightStartedAt` with garbage/malformed run stamps.
- **`src/nurse/sessions.ts`** (72.2% → **100%**): invalid JSON, non-array, non-object entries, bad/empty `id`, missing/non-object `metadata`, bad/empty `lazarusJobId`, last-session-wins.
- **`src/nurse/vitals.ts`** (76.0% → **97.9%**): snapshot with only a `sonar` section (all-null fields), non-boolean/non-number fields, string audit counts (`?? 0` paths), empty `audit` (`ZERO_AUDIT` path), `diffVitals` null/unknown rows.

## Verification (all pass)

- `npm run build` — clean (`tsc`)
- `npm test` / `npm run test:coverage` — **17 files, 361 tests passed** (was 351)
- **Branch coverage: 78.35% → 83.24%** (target ≥80% met); lines 92.78% → 94.11%

## Remaining / not reached

- The run ended before I could extend tests to `src/agents/surgeon.ts` (68.7%), `src/nurse/chart.ts` (69.9%), `markdown.ts` (72.5%), `morning.ts` (72.4%), `html.ts` (76.5%), `night.ts` (77.5%), `gate.ts`/`triage.ts`/`verifier.ts` (80–82%) and `cli.ts`/`cli-report.ts` — those are the next targets if the 80% bar ever needs more headroom. The 80% goal itself is met.
- Branches I judged unreachable without changing source behaviour: the module-entry guards `if (entry !== undefined && import.meta.url === ...)` in `cli.ts` L55 / `cli-report.ts` L53 (only true when the file is the process entry point — testing it would require spawning the built CLI, which the no-real-runs rule discourages), and `surgeon.ts` L829/L790 `exitCode === null` / fallback-string sides that require a killed-with-signal execFile outcome the injected runners cannot produce. None were excluded or ignored.