Done. No commit — the standing rules leave committing to the workflow, so the 6 changed paths sit uncommitted as intended.

**What changed**

- `src/handover/summary.ts` — "What went wrong" is now rebuilt: complications and failures are merged by job id, each job gets exactly one line keeping only the clearest reason (final outcome beats rejection beats crash), the job id and its title (shortened to ≤60 chars) appear once, and night-level problems (e.g. missing `night.finished`) stay their own lines, first. Common reasons are plain words: "Tirion exited with code N" → "Tirion stopped before finishing the change"; time skips → "skipped: not enough time left in the night"; "no time left for a retry" is untouched. The whole summary is kept under 1800 chars: long lists are trimmed with "and N more" (fixes, wrong-section, needs-you), with a whole-line cut as last resort.
- `src/nurse/chart.ts` — `Complication` gained an optional `title` and a `"skipped"` kind; `night.time_left` log events become skipped complications; `plainFailures` no longer calls a skipped job a failure.
- `src/nurse/nurse-agent.ts` — the fallback headline says "Night stopped early: N merged, N rejected, N need a human" when the log has no `night.finished` (`dischargedAt === null`), and keeps "Night closed: ..." when the night did finish.
- Tests: the complaint's test-night example is a fixture in `test/handover/summary.test.ts` (one J01 line, no "J01: J01", plain reason, honest headline), plus per-point tests for merging, plain reasons, time skips, title shortening, the 1800-char budget, and the hard-cut path; new `test/nurse/chart.test.ts` covers `night.time_left`/titles/skipped-failures; `test/nurse/nurse-agent.test.ts` covers both headline variants.

**Verification**

- `npm test`: 785 passed, 0 failed, 0 skipped (26 files).
- `npm run test:coverage`: passes; line coverage 96.51% overall (baseline was 96.4%). Touched files: `summary.ts` 100%, `chart.ts` 96.4%, `nurse-agent.ts` 96.53%.
- `npm run build` and `npx tsc --noEmit`: clean.

Nothing remains; nothing fails.