Done. Everything passes: `tsc --noEmit` clean, `npm run build` clean, full suite **1125 tests passed, 0 skipped** (8 new).

**What changed**

- `src/agents/surgeon.ts` — new exported helper `readNoSafeFixLine(answerPath, reader?)` with an injectable `AnswerFileReader` (defaults to reading from disk). Returns the first line starting with `no safe fix:` (case-insensitive, leading spaces allowed, trimmed), or `null` when no line matches or the file can't be read.
- `src/night.ts` — new terminal `StoredJobStatus "no_safe_fix"`:
  - `runAttempt`: when the Surgeon ends `no_change`, the answer file is checked; a found line ends the attempt as `{ noSafeFix }` (takes precedence over the attempt-2 recovery path).
  - `runPlannedJob`: stores the job as `no_safe_fix` with that line as its reason, logs `job.no_safe_fix { jobId, reason }`, and returns — no retry, and the second pass (which filters `needs_human`) never sees it.
  - `storedJobState` validation and `isTerminal` accept/treat it as terminal; `countJobs`, `NightSummary` and `night.finished` carry `jobsNoSafeFix`.
  - A `no_change` without the line keeps today's behaviour exactly (retry + second-pass retry).
- Tests — `test/agents/surgeon.test.ts`: 5 helper tests (mixed case, leading spaces/tabs, first-match wins, default disk reader, no match → null, missing file → null, failing reader → null). `test/night.test.ts`: 3 tests — one attempt then `no_safe_fix` stored + event + `night.finished` count; a `no_safe_fix` job stays out of the second pass while a `needs_human` job is retried; without the line the existing retry happens. The CLI mock summary was updated with the new field.

**Coverage of touched files** (overall 97.28% lines, threshold 80%): `night.ts` 95.97% stmts / 96.13% lines, `surgeon.ts` 99.46% stmts / 99.63% lines — lcov confirms every new line is covered; the remaining gaps (night.ts 678-683/694-704 etc.) are pre-existing uncovered paths.