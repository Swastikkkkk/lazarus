Done. Everything verified green before the limit:

**What changed**
- `src/eval/futureagi.ts` — `summarize` now always says something. Segments, joined with ", ": `handover grounded <score>` and `facts <score>` when cloud results exist; `<passed> of <total> offline checks passed` counting every local check (handover + tickets, identified by the two cloud metrics `Groundedness`/`Factual Accuracy` vs everything else); then `cloud scores off (no Future AGI keys)` when no cloud results were given, or `cloud not scored` when cloud results exist but none scored. `scored`, `passed` and `lowest` are untouched. Examples now render exactly as specified, e.g. `Future AGI: 4 of 5 offline checks passed, cloud scores off (no Future AGI keys)` and `Future AGI: handover grounded 0.92, facts 0.88, 5 of 5 offline checks passed`.
- `test/eval/futureagi.test.ts` — new tests: both examples exactly, handover-only local check (`1 of 1 offline checks passed, cloud scores off (no Future AGI keys)`), all-failed cloud results (`…cloud not scored`), and a never-empty-text test (empty batch, local-only, unscored cloud, scored cloud). Existing two tests updated to the new wording; all assertions stay exact.
- `test/handover/card.test.ts` — scope note: these tests run the real `summarize` through `runReportCli` and asserted the old `…ticket checks passed` text, so the full suite could not pass without updating six expectation strings to the new format (same strictness, no weakened assertions). No source file outside `futureagi.ts` was touched.

**Checks** (all run, all passing)
- `npx vitest run test/eval/futureagi.test.ts` first, then the card tests: 31/31 passed.
- `npm run test:coverage`: exit 0 — full suite green (43 test files passed, none skipped), coverage thresholds met; the new branches are exercised by the tests above.
- `npx tsc --noEmit`: clean.

No commit made — the standing rules say the workflow commits, not me. The three modified paths (`src/eval/futureagi.ts`, `test/eval/futureagi.test.ts`, `test/handover/card.test.ts`) are uncommitted in the working tree.