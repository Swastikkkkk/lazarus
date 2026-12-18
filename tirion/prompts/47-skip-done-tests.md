Prompt 46 added the already-done pre-check (preCheckJob in src/night.ts) and shared-fix jobs in src/agents/planner.ts, but no tests, and preCheckJob calls the real runCommand, so tests cannot fake it. Fix that and add the tests. Touch only src/night.ts, test/night.test.ts and test/agents/planner.test.ts.

1. Add an optional commandRunner to the night options (default runCommand from triage.ts) and use it in preCheckJob for both the install and checkDoneCondition's runner. Nothing else in night.ts changes.
2. Tests in test/night.test.ts with fakes only (fake commandRunner returning canned npm audit JSON, injected surgeon/verifier/gate steps that record calls):
   - an audit job whose pre-check passes: the Surgeon is never called, job.already_done is logged, the job state is already_done, and the summary counts it in jobsAlreadyDone.
   - the audit JSON still lists the package: the Surgeon runs.
   - the install exits non zero: job.precheck.install_failed is logged and the Surgeon runs.
   - a job with a different done condition: the commandRunner is never called for a pre-check.
   - a resumed job that already has saved state is not pre-checked.
3. Tests in test/agents/planner.test.ts: two security seeds with the same fixAvailable become one job whose title lists both packages; more than 5 packages end with "and N more"; seeds without a shared fix stay separate.

The whole suite must pass, coverage must be at or above 93% lines, and no skipped tests. Keep it under 250 lines.
