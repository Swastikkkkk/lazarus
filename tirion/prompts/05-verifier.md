Continue building Lazarus in this repository. Read README.md, docs/PLAN.md, src/ and test/ first. Steps 1 to 4 are done: the scaffold, the Omega checkpoint adapter, Triage, the Planner and the Surgeon.

Build the Verifier in src/agents/verifier.ts. This is part 1 of 2; the Gate and the merge come in the next step, so do not build them now.

Verifier contract. Input: the job and the commit sha the Surgeon produced on lazarus/job-<id>, in the worktree workspace/worktrees/<job-id>.
1. Run the patient's build and test commands in the worktree, through the injected runner with no shell: the build step from chooseBuildScript, then the test command with coverage. Record the pass and fail counts and the coverage percentage, and parse the coverage from the lcov file the tests write.
2. Check the job's doneCondition with its own check. If the job's done condition is not met, the verifier fails the job.
3. Return a verification result: passed or failed, with the reasons.

Checkpoint verifier:<job-id> through the Omega-backed adapter, and log the tests.result event. A resumed night must not verify a finished job again.

Tests in test/agents/verifier.test.ts use fakes for the runners and cover: a passing build and tests, a failing test, a failing doneCondition, and a resume with the verifier already done. No network and no real build in unit tests. Keep coverage of src/agents/verifier.ts at 85% or more.

Rules: do not create or change anything under .github/. Do not add secrets to any file. Do not add AI attribution anywhere. Do not run git commit or git push for this repo itself. The workflow commits. Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the contract as built, the test count, the coverage number, and anything you could not do.
