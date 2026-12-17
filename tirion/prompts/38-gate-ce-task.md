Prompt 35 was too big and timed out. This is its first half. Change only src/agents/gate.ts and test/agents/gate.test.ts. Be quick: read only runGate and pollQualityGate in gate.ts and the gate poll tests.

1. Fail fast in pollQualityGate. When the response is an HTTP 4xx other than 429, stop at once and return status "ERROR_HTTP" with the reason "quality gate status request failed with HTTP <code>: <message>", where message is the first errors[].msg from the JSON body if there is one. 429, 5xx and network errors keep retrying until the timeout, as today.
2. Read the analysis that was just sent. After sonar-scanner exits 0, runGate reads ceTaskId from path.join(worktreePath, ".scannerwork", "report-task.txt") (a key=value file). If it is found:
   - Poll GET <baseUrl>/api/ce/task?id=<ceTaskId> with the same token, interval and timeout until task.status is SUCCESS, FAILED or CANCELED. Same fail-fast rule for 4xx.
   - FAILED or CANCELED fails the gate with status "CE_FAILED" and the task's errorMessage as the reason.
   - On SUCCESS, call pollQualityGate with a new optional analysisId, which makes it query project_status?analysisId=<id> instead of projectKey and branch.
   If report-task.txt is missing, keep today's behavior.
3. Add ceTaskId and analysisId (string or null) to GateResult and pass them through finishGate, so they land in the checkpoint.
4. Keep the OK and ERROR handling, the conditions, the lcov and exclusion reading, and the scanner args exactly as they are. No exclusions, no sonar.qualitygate.wait=false.

Tests with fakes only (a fake fetch that answers by URL, and a temp worktree with .scannerwork/report-task.txt): 400 with an errors body fails at once with its message; 503 then OK retries; ce task SUCCESS then project_status by analysisId; ce task FAILED gives CE_FAILED; no report-task.txt keeps the old branch query.

The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 180 lines of change.
