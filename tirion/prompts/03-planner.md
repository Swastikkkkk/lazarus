Continue building Lazarus in this repository. Read README.md, docs/PLAN.md, src/, and the tests under test/ first. Steps 1 and 2 are done: the scaffold, the Omega-backed checkpoint adapter, and the Triage agent that produces a vitals record.

Build the Planner agent in src/agents/planner.ts. The Planner turns a vitals record from Triage into an ordered list of fix jobs for the patient.

Input: the vitals record that src/agents/triage.ts produces.

Output: an array of jobs, in this order of treatment: build first, then tests, then security (npm audit advisories), then dependencies (outdated deprecated or vulnerable packages), then code smells and Sonar issues, then bug fixes from open issues if any are given. Each job has:
- id: "J01", "J02" and so on, stable for the same vitals
- concern: one of build, tests, security, deps, smells, bugs
- title: a short imperative sentence, one concern only
- doneCondition: a concrete check, such as "npm run build exits 0" or "npm audit reports no advisories for tough-cookie"
- branch: lazarus/job-<id>
- tirionPrompt: the exact text to send to `tirion --prompt`, with the target path and the done-condition in it

Rules:
- Safest first inside each concern. A job that changes a dependency version comes before a job that changes code that depends on it.
- One concern per job. Never merge two advisories into one job unless they are the same package.
- Deterministic: the same vitals always give the same plan. Use a fixed rule order as the plan. No model call is needed for this version. Keep a clearly named hook, planJobsWithModel, that is not called by default, for later.
- Cap the plan at 60 jobs. Record in the output how many findings were dropped.

Checkpoint: the Planner writes one JSONL event named plan.ready (with the job count and the first five titles) through the logger, and records its step through the checkpoint adapter, so a resumed night does not plan twice.

Tests in test/agents/planner.test.ts: ordering across concerns, one concern per job, the doneCondition and tirionPrompt content, the 60-job cap, and determinism. Use only plain fixture objects, with no network and no mocks needed. Keep coverage of src/agents/planner.ts at 90% or more.

Rules: do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push; the workflow commits. Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the planner's rules, the test count, the coverage number, and anything you could not do.
