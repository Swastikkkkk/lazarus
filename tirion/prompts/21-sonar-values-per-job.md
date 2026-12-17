Record the SonarQube quality-gate condition values for each job, not just pass or fail.

1. In src/agents/gate.ts, when the project status poll returns, keep every condition from projectStatus.conditions: metricKey, status, actualValue, errorThreshold. Return them with the gate result.
2. Store the conditions in the job's checkpoint detail, under the gate step, so a resumed night has them.
3. In src/nurse/chart.ts or src/nurse/morning.ts, show the conditions for each merged job in the morning report (a small table per job). Keep the existing report sections as they are.
4. Tests: fake fetch responses with pass, fail and missing-condition cases. Mocks only.
