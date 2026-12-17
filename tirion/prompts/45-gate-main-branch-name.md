On the Dec 17 night, job J07 passed the Surgeon and the Verifier, and the gate ran in main mode, but SonarQube Cloud still answered HTTP 403 "Organization is not allowed to access data from non main branches." Cause: main mode drops -Dsonar.branch.name, so the scanner auto-detects the branch from the GitHub Actions environment, which is the Lazarus repo's own ref ("main"), not the patient's main branch ("master"). The analysis lands on a non-main branch.

Fix it in src/agents/gate.ts and its test only:
1. In main mode, both the job scan and the restore scan pass -Dsonar.branch.name=<patient main branch> together with -Dsonar.projectVersion. The patient main branch is env.TARGET_BRANCH trimmed, default "main" (the same rule as src/config.ts).
2. Branch mode stays exactly as it is.
3. Update the existing main mode tests: they now expect -Dsonar.branch.name=<TARGET_BRANCH> and the projectVersion, for the job scan and the restore scan. Add one test with TARGET_BRANCH unset that expects "main".

No exclusions, no change to the gate itself. The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 60 lines of change.
