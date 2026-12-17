The Sonar gate never runs on the request fork, because the Verifier rejects every job before the Gate. It asks for things request can never give:
- No build script, so it falls back to `npm test`, which runs lint, the tape tests and a PhantomJS browser test that cannot run on a server.
- It needs `npm test -- --coverage` to exit 0, but request makes coverage with `npm run test-cov` (nyc, writes coverage/lcov.info).
- Any test that already failed before the job blocks every job.

Fix the Verifier (src/agents/verifier.ts) and what Triage records for it (src/agents/triage.ts):

1. Patient test command: read LAZARUS_PATIENT_TEST_COMMAND (a shell-free command line split on spaces, for example "npm run test-cov"). Default "npm test -- --coverage" when unset. Triage and the Verifier use the same command, so the baseline and the job run are compared like for like.
2. Build: when the patient has no build script, the build step is "skipped", not a fallback to the test script, and a skipped build does not reject a job. A real build script that fails still rejects.
3. Tests against the baseline: Triage records the failing test count at the base. The Verifier rejects a job only when its run fails more tests than the baseline, or the tests could not run at all, or the job's done condition is not met. Equal or fewer failures pass. Log both counts in the job.rejected or verifier result event.
4. Coverage: when coverage/lcov.info is missing, record coverage as not measured instead of rejecting. The Sonar gate still judges coverage on new code.
5. In src/agents/gate.ts, when coverage/lcov.info exists in the worktree, pass -Dsonar.javascript.lcov.reportPaths=coverage/lcov.info to the scanner so Sonar sees the coverage. Do not add any exclusion, and do not change the quality gate wait.

Tests with fakes only: custom test command reaches both Triage and Verifier; no build script is skipped and passes; a failing real build rejects; more failures than baseline rejects, equal passes; missing lcov passes with coverage null; the gate adds the lcov argument only when the file exists.

Keep it under 300 lines. Touch only verifier.ts, triage.ts, gate.ts, their tests and one README line for LAZARUS_PATIENT_TEST_COMMAND.
