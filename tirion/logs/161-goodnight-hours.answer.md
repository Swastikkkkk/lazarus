Done. `/lazarus goodnight 6` now budgets 6.75 hours, so the 6-hour night delivers its full requested work.

**Changed (only `src/bot/commands.ts` and `test/bot/commands.test.ts`):**
- `dispatchInputs`: for long nights (hours > 5.5), `night_hours` is now `String(hours + 0.75)` — written without trailing zeros ("6.75" for 6, "7.5" for 6.75, "7.75" for 7); short nights keep `night_hours: ""`.
- `plan_concerns` is now `tests,security,deps,smells,bugs,coverage` for every night.
- Reply text untouched — it still names the requested hours ("🌙 Good night. 6 h shift starting.").

**Tests:**
- Updated the two assertions holding old values in the default 7-hour exact-inputs test (`plan_concerns`, `night_hours: "7"` → `"7.75"`).
- Added an exact-inputs test for a 6-hour night (`night_hours: "6.75"`, reply names 6 h).
- Converted the 3-hour short-night test to full exact-inputs (`minutes: "192"`, `legs_left: "0"`, `night_hours: ""`).

**Verification:** changed file 24/24 first, then `npm run build`, `npx tsc --noEmit`, `npm run test:coverage` all exit 0; full suite 1618 passed, 0 failed, 0 skipped (45 files). Coverage of `src/bot/commands.ts`: 97.6% statements, 93.5% branches, 100% lines (uncovered branches are the pre-existing date-parse guards at lines 93–99/116, untouched). No commit made — the workflow commits.