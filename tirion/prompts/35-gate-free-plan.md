The first real job (J01 on the request fork, Dec 17) passed the Verifier, and the scanner analyzed branch lazarus/job-J01, but SonarQube Cloud refuses to return its quality gate: every call to api/qualitygates/project_status for that branch, by branch or by analysisId, answers HTTP 400 "Organization is not allowed to access data from non main branches." The free plan only gives gate data for the main branch. The gate then retries that 400 for 20 minutes. The project's new code definition is "previous_version".

Fix src/agents/gate.ts so the gate works on the free plan without weakening it:

1. Wait for the analysis that was just sent, never an older one. After sonar-scanner exits 0, read ceTaskId from <scan dir>/.scannerwork/report-task.txt, poll GET /api/ce/task?id=<ceTaskId> until SUCCESS, FAILED or CANCELED, then read GET /api/qualitygates/project_status?analysisId=<analysisId>. Keep the OK and ERROR handling and the conditions as they are. A FAILED or CANCELED task fails the gate with its errorMessage.
2. Fail fast: an HTTP 4xx other than 429 ends the gate at once with the server's error message as the reason. 429, 5xx and network errors keep retrying until the existing timeout.
3. Add LAZARUS_SONAR_GATE_MODE, "branch" (default, today's behavior) or "main".
   In main mode:
   - Scan the job's worktree as the main branch: no sonar.branch.name, and -Dsonar.projectVersion=<runId>-<jobId>-a<attempt>, so the new code Sonar judges is exactly this job's change against the previous analysis.
   - If the gate does not pass, re-scan the patient's target checkout at its current HEAD with -Dsonar.projectVersion=<runId>-<jobId>-restore and wait for that task too, so the main branch shows real master again. Log gate.restored { ok, reason }. A failed restore does not change the job's verdict but is logged.
   - Before each scan, run the night's lcov rule as today.
4. Record the mode, ceTaskId and analysisId in the gate result and its checkpoint. A resumed night reuses a finished gate result and does not scan again.
5. Never add exclusions, never change the gate, never pass sonar.qualitygate.wait=false.

Tests with fakes only (fake runner, fake fetch, temp report-task.txt): the poll reads the new analysis by id; HTTP 400 fails at once with its message; 503 retries; main mode drops branch.name and sets the version; a failed gate in main mode runs the restore scan and logs gate.restored; a passing gate does not restore; branch mode is unchanged.

Keep it under 350 lines. Touch only src/agents/gate.ts, its test and one README line. Do not touch night.ts, nurse files or the verifier.
