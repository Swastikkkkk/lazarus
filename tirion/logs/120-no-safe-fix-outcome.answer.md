Time limit reached before edits could safely begin — I stopped rather than leave half-applied changes, since nothing can be compiled or tested in the remaining window (`node_modules` is missing, so even `npm ci` + build would consume the rest).

## What was done (investigation only — no files changed)

I mapped the full change surface for prompt 120:

- **`src/night.ts`** — `StoredJobStatus` (L94), `storedJobState` validation list (L820), `isTerminal` (L829), `countJobs` (L849), `NightSummary` (L68), the `runAttempt` no-change rejection at L679 (`Surgeon ended with status ${surgeon.status}`) and the second-pass filter at L269 (already excludes anything not `needs_human`).
- **`src/agents/surgeon.ts`** — `SurgeonResult` (L696) carries `answerPath`; the "no safe fix:" line lives in that answer file, so a helper (read + case-insensitive match on a line start) belongs here, with the file read injectable for tests.
- **Reports** — the existing "No safe fix" heading is the *planner's* advisory list (`src/nurse/chart.ts` `MorningModel.noSafeFix`, `src/nurse/markdown.ts` L207, `src/nurse/html.ts` L207, `src/handover/summary.ts` L353). The new surgeon-level `no_safe_fix` job outcome needs its own model field threaded from a new `job.no_safe_fix` log event through `src/nurse/events.ts`, then rendered under that section in markdown/html/summary while keeping it out of "Needs you"/"What went wrong".

## What remains

1. Add `no_safe_fix` status end-to-end in `night.ts` (state, terminal, count in summary + `night.finished`, `job.no_safe_fix { jobId, reason }` event, no retry/second pass).
2. Answer-file scan helper in `surgeon.ts` with injectable reader.
3. Thread job-level no-safe-fix entries into the nurse chart model and the three renderers.
4. Mocked tests for: no_change + "no safe fix:" line → `no_safe_fix`, no retry; no_change without it → today's behaviour; second-pass skip; summary/report counts and sections.
5. `npm ci`, then `npm run build`, `npm test`, `npm run test:coverage`, `npx tsc --noEmit`.

## Fails / blockers

Nothing new fails — the working tree has only the pre-existing uncommitted path; my edit set is empty, so there is no check to run and no commit (the workflow commits per repo rules). The sole blocker is the run's time limit, with `node_modules` absent on top.