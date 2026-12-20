Done. Everything passes; only the two files in scope were changed.

**What changed**

`src/nurse/nurse-agent.ts`:
1. **New final status**: `"no_safe_fix"` added to `NightJobFact.status` and to both `jobStatus` maps (`createReadNightTool` and `buildFallbackNote`). A `job.no_safe_fix` event — already surfaced by the chart as `MorningModel.jobNoSafeFix` — sets the job to `no_safe_fix` at stage `surgeon` with the event's reason. It is applied after the complications and the failures pass only adds jobs that are absent, so a later `rejected`/`needs_human` event never replaces it, and it can never be counted as rejected or needs-human.
2. **Counting**: `noSafeFix` added to `NightTotals` and to both counting loops; the fallback headline appends `, N no safe fix` only when N > 0 (e.g. "…1 need a human, 1 no safe fix").
3. **Model instructions**: the nurse system prompt now says a `no_safe_fix` job was correctly left unchanged because the protocol requires that code, and the note must describe it that way, never as rejected or failed.
4. `runNurseAgent`'s valid job ids now include no-safe-fix jobs, so a model note mentioning J09 is accepted instead of forced to fallback.

`test/nurse/nurse-agent.test.ts`: the existing exact totals assertion now includes `noSafeFix: 0` (not weakened), plus a new `no_safe_fix jobs` describe with 5 mocked tests: J09 `no_safe_fix` with its reason and J11 `needs_human` with correct counts; a later rejected event does not overwrite `no_safe_fix` (facts and fallback headline); "1 no safe fix" appears in the headline only when there is one; the instructions mention `no_safe_fix`; and the agent path accepts a note mentioning the refused job.

**Verification**
- Changed tests first: 55/55 pass in `test/nurse/nurse-agent.test.ts`.
- `npm run build`, `npx tsc --noEmit`, `npm run test:coverage` all exit 0; **1138 tests in 27 files, 0 skipped**, coverage thresholds met.
- Coverage of the touched file `src/nurse/nurse-agent.ts`: 94.14% statements, 85.08% branches, 100% functions, 94.94% lines (remaining gaps are pre-existing runner-throw/logger lines, not the new code).

Note: `tirion/logs/available-models.txt` was already dirty when this session started (workflow model probe, timestamped before my first edit); I left it untouched, and per the standing rules I did not commit — the workflow commits.