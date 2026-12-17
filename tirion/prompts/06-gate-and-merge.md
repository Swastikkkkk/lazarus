Continue building Lazarus in this repository. Read README.md, docs/PLAN.md, src/ and test/ first. Steps 1 to 4 are done: the scaffold, the Omega checkpoint adapter, Triage, the Planner and the Surgeon.

Build the Gate and the merge in src/agents/gate.ts, on top of src/agents/verifier.ts which exists from the previous step. Do not change the Verifier. The previous step added an exclusion of src/agents/gate.ts in tsconfig.json because the file did not exist yet. Remove that exclusion now so tsc checks the Gate like any other file. Do not exclude any file from tsc, coverage or tests.

Gate contract. Input: the verified job branch.
1. Run a SonarQube Cloud analysis of the job branch with the sonar-scanner CLI through the injected runner, using project key from env SONAR_PROJECT_KEY_PATIENT and organization from SONAR_ORGANIZATION, with the token only in the SONAR_TOKEN env var and never in arguments. Pass the branch name so the analysis is attributed to lazarus/job-<id>. Set sonar.coverage.exclusions only if the patient's own config needs it, and never change the quality gate.
2. Poll GET /api/qualitygates/project_status?projectKey=...&branch=... on the SonarQube Cloud web API with global fetch and the bearer token. Poll every 15 seconds, for at most 20 minutes. Any HTTP error is a retry, not a pass.
3. The result is passed only if projectStatus.status is OK. Return the status, the failing conditions and the analysis link.

Merge rule. Only when the Verifier and the Gate both pass, merge lazarus/job-<id> into TARGET_BRANCH in workspace/target with --no-ff and the message "merge job <id>: <title> (gate passed)". Then push TARGET_BRANCH to origin only if env PUSH_PATIENT is "true". Never print the token. Never force-push. If the merge conflicts, abort the merge and fail the job.

Failure path. If the Verifier or the Gate fails, do not merge. The job branch stays for the record. Log job.rejected with the reasons, and return the failure to the Planner. Do not retry here. The Planner gives a job one retry and then skips it. A job that fails the gate twice is tagged needs-human in the log.

Checkpoints and logs. Checkpoint gate:<job-id> and merge:<job-id> through the Omega-backed adapter. A resumed night must not run a finished gate again, and must not merge a job twice: check whether the commit is already on TARGET_BRANCH before merging. Events: gate.result, job.merged, job.rejected, job.needs_human.

Tests in test/agents/gate.test.ts use fakes for the runners and for fetch, and cover: a gate OK, a gate ERROR, a gate timeout with fake timers, a merge that already happened, a merge conflict, and the PUSH_PATIENT flag. No network and no real sonar-scanner in unit tests. Keep coverage of src/agents/gate.ts at 85% or more.

Rules: do not create or change anything under .github/. Do not add secrets to any file. Do not add AI attribution anywhere. Do not run git commit or git push for this repo itself. The workflow commits. Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the contract as built, the test count, the coverage number, and anything you could not do.
