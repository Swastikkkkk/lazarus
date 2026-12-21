Night 6 round 1 planned "Update uuid to the latest version", renumbered it J07, but the job kept the planner's branch lazarus/job-J03, so the Surgeon failed twice with "fatal: 'lazarus/job-J03' is already used by worktree" and the job ended as needs a human. Change src/rounds.ts and test/rounds.test.ts only.

1. When a round's jobs get new ids, set each job's branch to the same branch name the planner gives a job with that id (lazarus/job-<new id>; reuse the planner's helper if there is one), and remap any dependsOn or other field that names an old id to the new id. Nothing in a renumbered job may still name the planner's original id.
2. Tests: a planned job J03 with branch lazarus/job-J03 renumbered to J07 has branch lazarus/job-J07; a job that depended on J03 now depends on J07; ids and branches never collide with the night's earlier jobs.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
