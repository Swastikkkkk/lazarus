Done. All checks green.

**What changed** (only `src/bot/commands.ts` and `test/bot/commands.test.ts`):

- **status** — running: `🌙 Night shift on: started <N> min ago\n<run link>`; finished: `☀️ Last night: <outcome> <N> h ago\n<run link>` with outcome `done`/`stopped`/`failed` for success/cancelled/failure and the raw conclusion otherwise (new `outcomeWord` helper). Raw run id no longer appears anywhere; `No night has run yet.` unchanged.
- **goodnight** — `🌙 Good night. <hours> h shift starting.`, already running: `🌙 A night is already on.`, bad hours text unchanged.
- **wakeup** — `☀️ Waking the crew. Logs and report still get saved.`, nothing running unchanged.
- **Owner check** — `🔒 Only the night's owner can start or stop a night.`
- **GitHub error** — `⚠️ GitHub didn't answer. Try again in a minute.`
- **Unknown command** — `Commands: status, report, goodnight [1-7], wakeup`
- **report** — untouched (text still passes through from the morning report).
- Tests updated to the exact texts, plus two new ones: an outcome-mapping test (cancelled→stopped, failure→failed, other conclusion kept) and a run-id hygiene test using a run id absent from the run URL, asserting no non-report reply contains it while `report` does (it's the pass-through exception).

**Checks**: changed test file first (23/23 pass, 0 skipped), then `npx tsc --noEmit` clean, `npm run build` clean, `npm test` 1271/1271 pass across 33 files, `npm run test:coverage` exit 0 — thresholds met, coverage not dropped.

**Coverage of touched file**: `src/bot/commands.ts` — 100% lines, 100% functions, 97.6% statements, 93.5% branches (the uncovered lines are the pre-existing invalid-timestamp fallbacks). No skipped or weakened tests; nothing committed (the workflow commits).