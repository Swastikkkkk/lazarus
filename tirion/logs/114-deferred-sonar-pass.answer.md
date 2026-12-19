Done. The Verifier no longer reads a passed done condition as a failure, so per-file SonarQube jobs (J09, J10, J12–J16) can reach the gate.

**What changed**
- `src/agents/verifier.ts`:
  - `verifyJob` only copies done-condition reasons into the verification reasons when `doneCondition.passed` is false (was: always pushed, so the deferral text on a passing check failed verification).
  - `DoneConditionResult` gained optional `notes?: string[]`; the per-file Sonar branch now returns `{ passed: true, reasons: [], notes: ["file changed; final SonarQube check deferred to gate"] }`.
  - `VerificationResult` gained optional `notes?: string[]`, populated from the done condition and included in the result object, so the `tests.result` log event carries it for the report.
- `test/agents/verifier.test.ts`:
  - New `verifyJob` test: per-file Sonar job, file changed against merge base, tests matching → status passed, `reasons` empty, note present in the result and in the logged `tests.result` event.
  - The two `checkDoneCondition` per-file Sonar tests now assert the note sits in `notes` with empty `reasons` (strictly stronger assertions).
  - The failing done-condition test gained `expect(result.notes).toEqual([])`; the audit-chain checker tests are untouched.

**Checks (all pass)**
- Changed file first: `vitest run test/agents/verifier.test.ts` — exit 0.
- Full suite with coverage: 27 files, **1090 passed (1090)**, none skipped.
- `npx tsc --noEmit` clean, `npm run build` ok.
- Coverage of touched files: `src/agents/verifier.ts` 99.1% lines / 91.05% branches; `src/agents` 98.1% lines / 89.41% branches.

Per the run rules I did not commit — the workflow commits; the two changed files are the working set. Nothing remains, no failures.