Implemented the unattended night loop and `npm run night` CLI:

- Clone/fetch under `workspace/target`.
- Omega-backed checkpointing and crash resume.
- Triage → Planner → Surgeon → Verifier → Gate → Merge.
- Exactly one retry per job with failure reasons added to Tirion’s prompt.
- Job/time budgets, needs-human handling, JSONL logs, and stdout events.
- Correct CLI exit codes: `0` after normal completion, `1` on unhandled crashes.

Validation:
- `npm run build`: passed
- `npm test`: **153 tests passed**
- `npm run test:coverage`: passed — **93.40% overall**, **87.43% for `src/night.ts`**

No incomplete implementation. Vitest emitted a non-fatal warning because the external GitHub step-summary path is read-only; all commands exited successfully.