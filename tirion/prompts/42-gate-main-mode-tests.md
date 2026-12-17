Prompt 39 added the gate's main mode and restore scan to src/agents/gate.ts but no tests, so gate.ts line coverage fell from 91% to 80%. Add the missing tests. Change only test/agents/gate.test.ts. Do not change src/ unless a test shows a real bug, and then fix only that bug.

Use fakes only (fake scanner runner that records its args and cwd, fake fetch that answers by URL, a fake logger that keeps events in memory, temp dirs with .scannerwork/report-task.txt). Cover:
1. LAZARUS_SONAR_GATE_MODE unset or "branch": args include -Dsonar.branch.name, no projectVersion, result.mode is "branch".
2. "main": args have no sonar.branch.name and include -Dsonar.projectVersion=<runId>-<jobId>-a<attempt>; runId "run" and attempt 1 when they are not given; result.mode is "main".
3. Main mode, gate OK: no restore scan, no gate.restored event.
4. Main mode, gate ERROR: a second scan runs with cwd at targetPath and projectVersion <runId>-<jobId>-restore, and gate.restored is logged with ok true when the restore gate is OK. The job result stays failed.
5. Main mode, restore scanner exits non zero or throws: gate.restored has ok false and a reason, and the job result is unchanged.
6. Main mode without report-task.txt: project_status is queried with projectKey and no branch parameter.
7. buildSonarScannerArgs with and without projectVersion.

The whole suite must pass, gate.ts line coverage must be at least 90%, and no skipped tests. Keep it under 250 lines.
