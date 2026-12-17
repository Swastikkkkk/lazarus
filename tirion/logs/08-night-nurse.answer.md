Everything is green. Final state of this task:

**Nurse charting feature — complete.** Implemented per `docs/TIRION_PROMPTS.md`:
- **Session store** (`src/nurse/sessions.ts`): reads `runs/<stamp>.jsonl` night logs, picks the latest run by default or by `--run <stamp>`, returns null when no night exists.
- **Event model** (`src/nurse/events.ts`): typed night/surgeon/verifier/gate/merge/triage events, JSONL lines → strongly typed records.
- **Vitals** (`src/nurse/vitals.ts`): before/after snapshots (build, tests, coverage, Sonar bugs/vulns/hotspots/smells, audit findings, outdated deps) with numeric arrows for change.
- **Timeline** (`src/nurse/timeline.ts`): padded-clock event log with phase, event kind, job tag, and human reason lines.
- **Morning report** (`src/nurse/morning.ts` + `markdown.ts` + `html.ts` + `chart.ts`): fixed section order — Shift, Vitals table, Timeline, Treatment log, Complications (rejected fixes/needs-human/crashes first), What failed, Needs a doctor — rendered as Markdown and HTML, with links back to the chart file, Sonar dashboard, and commit hashes.
- **CLI** (`src/cli-report.ts`): `npm run report [-- --run <stamp>]`, exit 1 with a clear message when no night chart exists.

**Last-round fixes:** real bugs — `nightStartedAt` fallback sliced the run stamp at the wrong offset (19 → 10), the timeline read vitest totals from the top level instead of the nested `tests` object, and `{}` details no longer count as vitals snapshots. Test corrections — `seedNight` now seeds only the real night by default (`secondRun` opt-in), the J05 fixture job exercises the "gate still reports" doctor path (a job rejected at verification never reaches the gate, so J02 couldn't), and discharge-time/padding assertions were aligned to the fixture.

**Verification:** `npm test` — 208 passed / 0 failed (14 files); `npm run build` (tsc) — clean. The EROFS lines in test output are the runner's read-only `GITHUB_STEP_SUMMARY` path being logged by a caught write, not a failure. Changes are uncommitted; no commit was requested.