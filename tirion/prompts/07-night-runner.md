Continue building Lazarus in this repository. Read README.md, docs/PLAN.md, src/ and test/ first. Steps 1 to 6 are done: the scaffold, the Omega checkpoint adapter, Triage, the Planner, the Surgeon, the Verifier and the Gate with its merge.

Build the night runner in src/night.ts and the entry point src/cli.ts. This is the main loop that runs the crew unattended for 6 hours or more. It must never stop to ask a human.

Start of a night:
- Load config from env (TARGET_REPO_URL, TARGET_BRANCH, and the flags PUSH_PATIENT and TIRION_* from the Surgeon).
- Make sure workspace/target exists. If it does not, clone TARGET_REPO_URL into it. If it does, fetch TARGET_BRANCH. Do not clone or touch anything outside workspace/.
- Open the checkpoint store for this night. If state exists from an earlier run, log night.resumed with how many steps are already done, in the form "resumed at job N of M, K steps skipped".
- Run Triage once (skipped when already done), then the Planner once (skipped when already done), then loop over the plan.

Loop over the plan in order. For each job:
- If the job is already merged or skipped in the checkpoint, skip it.
- Otherwise run the Surgeon, then the Verifier, then the Gate with its merge.
- If the Surgeon, the Verifier or the Gate fails, give the job exactly one retry: send the Surgeon back with the failure reasons added to the Tirion prompt. If the second attempt fails, mark the job needs-human and continue with the next job. The Planner's retry rule is the only retry rule. Do not add another.
- Budgets: stop starting new jobs when the night has run for NIGHT_MAX_HOURS (default 6), or when NIGHT_MAX_JOBS jobs have been attempted (default 60). Log night.finished with the reason.

Crash safety: every step is checkpointed through the Omega-backed adapter before the next one starts, so a kill at any point resumes at the job it was on. A finished Tirion run is never launched again. Use the checkpoint to decide everything: do not keep the plan or the job state only in memory.

Logging: write runs/<run-start>.jsonl and runs/<run-start>.log through the logger. Events: night.started, night.resumed, triage.vitals, plan.ready, job.started, tirion.finished, tests.result, gate.result, job.merged, job.rejected, job.needs_human, night.finished. The run start stamp is set once, when the night starts.

Entry point: npm run night starts the loop. Add a script "night" in package.json that runs the compiled src/cli.ts. The CLI prints one line per event to stdout as well. It exits 0 when the loop finishes, even if some jobs needed a human, and exits 1 only on a crash it could not handle.

Tests: unit tests in test/night.test.ts with fakes for the Triage, Planner, Surgeon, Verifier and Gate steps. Cover: a full night of two jobs where both merge, a job that fails once and then passes on its retry, a job that fails twice and is marked needs-human, the NIGHT_MAX_JOBS budget, the NIGHT_MAX_HOURS budget using a fake clock, and a resume where two jobs are already done. No network and no real Tirion in unit tests. Keep coverage of src/night.ts at 85% or more.

Rules: do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not remove or weaken any test, and do not exclude any file from tsc, coverage or tests. Do not run git commit or git push for this repo. Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: what the loop does, the test count, the coverage number, and anything you could not do.
