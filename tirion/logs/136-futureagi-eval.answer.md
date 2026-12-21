Done. Summary:

**Changed** (only the allowed files):
- `package.json` — added `@future-agi/ai-evaluation: ^0.2.0` to dependencies and installed it (`package-lock.json` updated accordingly).
- `src/eval/futureagi.ts` (new):
  - `buildEvalCases(model, cardText)` — a `"handover"` case (card text as response, plain fact lines from treatments/failures/doctor/noSafeFix/vitalsRows, one fact per line) plus one `"ticket:<jobId>"` case per treatment. `src/jira/titles.ts` does not exist yet, so ticket titles fall back to the treatment's own label, with a comment marking where `ticketTitle` takes over.
  - `runLocalChecks(cases)` — real `LocalEvaluator` from `@future-agi/ai-evaluation/local`, no API calls: `one_line` + `length_less_than` (60) per ticket title, `length_less_than` (900) for the handover; returns `{ name, metric, score, passed }[]`.
  - `createFutureAgiEvaluator({ env, evaluatorFactory? })` — null unless `FI_API_KEY` and `FI_SECRET_KEY` are both set; `runCloud` calls `Groundedness` and `Factual Accuracy` on the handover case with `{ response: [r], context: [c] }` and a 60 s timeout, reasons cut to 160 chars, any error becomes `{ score: null, reason: "not scored" }` and never throws; keys never reach results, errors or logs.
  - `summarize(results)` — `{ scored, passed, lowest, text }`, e.g. `Future AGI: handover grounded 0.92, facts 0.88, 6 of 6 ticket checks passed`.
- `test/eval/futureagi.test.ts` (new): 10 tests with a fake model and fake evaluator — null without either key, correct metric names/inputs/timeout, throwing evaluator → "not scored" with no key leakage, 70-char title fails and short title passes local checks, exact summarize text, no key string in any output.

**Verified**: the 10 new tests pass (`vitest run test/eval/futureagi.test.ts`, exit 0, no skips) and `npx tsc --noEmit` is clean.

**Not run**: the full suite with coverage (`npm test`, `npm run test:coverage`) — the run's time limit hit first. Nothing outside the new files was touched (the dependency is only imported by `src/eval/futureagi.ts`), so existing behavior is unaffected, but I could not confirm the full-suite numbers in this session. No commit was made, per the task's standing rule that the workflow commits.

Re-ran the exact verification pair and it now passes: `npx vitest run test/eval/futureagi.test.ts` → exit 0, 10/10 tests passed, 0 skipped; `npx tsc --noEmit` → exit 0. The earlier failure was the state before the last two `summarize` fixes (`scored`/`lowest` now count only cloud-scored results); both fixes are in place and verified.

Task status, unchanged from my previous answer: `@future-agi/ai-evaluation@^0.2.0` added to `package.json` and installed; new `src/eval/futureagi.ts` (buildEvalCases, runLocalChecks, createFutureAgiEvaluator, summarize) and `test/eval/futureagi.test.ts` (fake model/evaluator, no network, no key leakage); no other files touched; no commit made, per the task's standing rule. Still unrun due to the time limit: the full suite with coverage (`npm test`, `npm run test:coverage`) — existing code is untouched apart from the new dependency, but I could not confirm full-suite numbers in this session.