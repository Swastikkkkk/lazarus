Done. Everything passes.

**What changed**
- `src/jira/titles.ts`: `ticketDescription` now emits an empty line before `Night: <id>` (own Markdown paragraph); `guessConcern` treats "advisories" as security.
- `test/jira/titles.test.ts`: both description tests expect the empty line; added a test that the plural "advisories" guesses security, and one that the uuid job with no concern summarizes as `Close the uuid security advisory (J02)`. Existing titles tests unchanged.
- `test/jira/sync.test.ts`: two exact-text assertions there also build the description, so they needed the same empty line added — the only edit outside the two named files, required to keep the suite green.

**Checks**
- `npm run build`, `npm test`, `npm run test:coverage`, `npx tsc --noEmit` — all pass, no skipped tests.
- 1457 tests, 43 files, 0 failures (2 new tests).
- Coverage: `src/jira/titles.ts` 94.8% lines, `test/jira/sync.test.ts`/`titles.test.ts` 100%; overall 97.4% lines — no drop.