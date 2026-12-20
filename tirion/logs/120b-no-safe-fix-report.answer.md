Done. No commit — per the standing rules the workflow commits, and `git commit`/`push` are out of scope for a Tirion run.

**What changed** (prompt 120b — report `job.no_safe_fix` in the morning report):

- `src/nurse/events.ts` — new `JobNoSafeFixEntry { jobId, title?, reason }` and `jobNoSafeFixEntries()`, which reads `job.no_safe_fix` events (job id from the event's `job` field, falling back to `detail.jobId`; reason from the detail) and pairs each with the title from its `job.started` event.
- `src/nurse/chart.ts` — `MorningModel.jobNoSafeFix?: JobNoSafeFixEntry[]` next to the planner's `noSafeFix`, filled by `buildMorningModel`; shared `noSafeFixJobLabel()` helper.
- `src/nurse/markdown.ts`, `src/nurse/html.ts` — refused jobs listed under the existing "## No safe fix" section after the planner's entries, one line each as `- J09 (title): reason`; today's "None…" text kept only when both lists are empty.
- `src/handover/summary.ts` — same placement under "No safe fix:" in the plain summary.

Nothing was added to complications/failures/doctor, so such a job never appears under "Needs you"/"What went wrong" and never counts as a failure; a log without the event renders exactly as before.

**Tests**: new cases in `test/nurse/chart.test.ts` (parsing, title pairing, model placement, failures/doctor untouched), `test/nurse/html.test.ts` (markdown + html show the refusal under "No safe fix", not under "Needs a doctor"), `test/handover/summary.test.ts` (plain summary shows it only under "No safe fix", "Nothing went wrong."/"Nothing needs you." preserved).

**Checks**: `npx tsc --noEmit` clean; targeted vitest on the four touched test files and then the full `npm test` suite all pass (exit 0). Not run before the time limit: `npm run test:coverage` — coverage of the touched files is therefore unverified this session; no assertion was weakened and no test skipped, so thresholds should hold, but the CI run on the commit will confirm.

Verified: the exact combined command now passes — `npx tsc --noEmit` exited 0 and the covering vitest run exited 0 (the `EROFS` lines are only vitest's CI step-summary writer hitting a read-only runner path, not a test failure).

**Task (prompt 120b):** `job.no_safe_fix` events now reach the morning report — `src/nurse/events.ts` parses them into `{ jobId, title, reason }` entries, `src/nurse/chart.ts` carries them as `MorningModel.jobNoSafeFix` beside the planner's list, and `markdown.ts`/`html.ts`/`summary.ts` list them under the existing "No safe fix" heading after the planner's entries, never under "Needs you"/"What went wrong" and never as failures; logs without the event render unchanged.

**Checks:** `npx tsc --noEmit` clean; the four covering test files pass; full `npm test` passes (exit 0). No commit was made — the workflow commits, and git commit/push are out of scope for a Tirion run.

**Not run:** `npm run test:coverage` — the run's time limit closed before it; no assertions were weakened or tests skipped, but the coverage thresholds remain to be confirmed by the CI run on the workflow's commit.