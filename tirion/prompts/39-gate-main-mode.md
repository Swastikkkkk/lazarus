Second half of prompt 35. SonarQube Cloud's free plan gives quality gate data only for the main branch: a job branch answers HTTP 400 "Organization is not allowed to access data from non main branches." Add a main mode to the gate. Change only src/agents/gate.ts, test/agents/gate.test.ts, one line in README.md, and one line in src/night.ts. Read only buildSonarScannerArgs, runGate and finishGate, and the context.steps.gate call in night.ts.

1. Read LAZARUS_SONAR_GATE_MODE from the gate's env: "branch" (default, today's behavior) or "main". Record mode in GateResult.
2. buildSonarScannerArgs gets an optional projectVersion. When it is set, the args have no -Dsonar.branch.name and add -Dsonar.projectVersion=<value>.
3. In main mode, runGate scans the job worktree with projectVersion "<runId>-<jobId>-a<attempt>" (add an optional runId to GateOptions; night.ts passes runId: context.checkpoints.runId in its context.steps.gate call, its only change; use "run" when runId is missing and attempt 1 when undefined). The project's new code is "previous_version", so Sonar judges exactly this job's change. The quality gate is read for the main branch: pass no branch to pollQualityGate when there is no analysisId.
4. Restore on failure. In main mode, if the gate status is not OK, scan the patient checkout at options.targetPath (default path.join(workspaceDir, "target")) with projectVersion "<runId>-<jobId>-restore", the same lcov and exclusion rules, and wait for its result the same way. Log gate.restored with { ok, reason }. A failed restore does not change the job's verdict. A passing gate never restores.
5. Never add exclusions, never change the gate, never pass sonar.qualitygate.wait=false. Branch mode stays exactly as it is.

Tests with fakes only: main mode drops branch.name and sets the version; a failing gate in main mode runs the restore scan in the target path and logs gate.restored; a passing gate does not restore; branch mode args are unchanged.

The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 180 lines of change.
