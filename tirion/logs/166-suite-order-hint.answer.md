Done. Everything the task asks for is implemented and verified.

**What changed**

- `src/agents/triage.ts` — `VitalsTestResult` gained an optional `durationSeconds`: the tests step now measures the wall time of the test command with the injected `now` clock and rounds it up (`Math.ceil`), recording it in both the parsed and unparseable result branches. Checkpoints written before this stay valid (the field is optional).
- `src/agents/planner.ts` — `planJobs` computes `suiteFast` (`durationSeconds ≤ 60`; absent duration = unknown = slow).
  - Tests jobs with a known file and coverage jobs get the new line *"The whole suite takes about 5 seconds: run it with LAZARUS_PATIENT_TEST_COMMAND to reproduce the failure first, and once more at the end to check that nothing else broke. Send its output to a file and read only the lines with 'not ok'."* instead of the old *"Do not run the patient's whole test suite; …"* line. Longer/unknown durations keep the old line, as do unknown-file tests jobs.
  - Every tests job with a known file also gets the shared-state-leak rule and the *"Read at most a few files before the first edit…"* rule.
  - The lint rule is now *"npm test also runs lint, which fails for older reasons. Do not fix lint."*
- Tests — `triage.test.ts`: the strict vitals assertions got a fixed clock so `durationSeconds: 0` is deterministic, plus a new test proving the command's wall time (4.5 s) is measured and rounded up to 5. `planner.test.ts`: new "fast suite guidance" suite asserting the exact lines for durations 5 and 60 (fast), 61, 600 and unknown, for known-file tests jobs, unknown-file tests jobs, and coverage jobs; the existing lint assertion was updated.

**Checks (all green)**

- Changed tests run first: `triage.test.ts` and `planner.test.ts` both pass.
- `npx tsc --noEmit` clean; `npm run test:coverage`: **1644 tests passed, 0 skipped** (45 files).
- Coverage: **97.4% lines / 88.9% branches** overall (97.38 / 88.91) — above the 88.4% branch floor; every new line and branch is covered (the remaining uncovered lines in both files are pre-existing), so nothing dropped. Touched files: `planner.ts` 91.97% branches / 98.97% lines, `triage.ts` 90.5% branches / 98.27% lines.

No commit made, per the standing rule that the workflow commits.