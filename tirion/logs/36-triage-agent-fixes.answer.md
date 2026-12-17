Both fixes are in, all checks pass.

**What changed**
- `src/agents/triage-agent.ts`: `diagnoseWithAgent` now guards before building any runner — `PLANNER_MODE=deterministic` returns the deterministic diagnosis with reason "agents disabled by PLANNER_MODE=deterministic", and a missing `NVIDIA_API_KEY` falls back at once. It also logs the `triage.diagnosis` event itself when given a logger (the previously unimplemented contract behind the skipped test).
- `src/night.ts`: removed its duplicate `triage.diagnosis` log (diagnoseWithAgent logs it), no double events.
- `test/night.test.ts`: the two timing-out planner-mode tests no longer reach a real model (guard + injected `triageRunner` fake in both agent-mode tests); the deterministic test now asserts the new fallback reason.
- `test/agents/triage-agent.test.ts`: unskipped "logs triage.diagnosis event" — it now passes against the implemented logging.

**Checks**: `npm run build` ✅, `npm test` ✅ 485 tests / 22 files passed (0 skipped/failing), `npm run test:coverage` ✅ exit 0, overall 94.03% statements.

**Coverage of touched files**: `night.ts` 93.1% stmts / 77.2% branch, `triage-agent.ts` 83.8% stmts / 66.9% branch — at or above the prior level.

No commit made, per the standing rules (the workflow commits).