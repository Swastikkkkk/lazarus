The Surgeon runs Tirion with its working directory set to the job's git worktree (workspace/worktrees/<job>), but the prompt that toJob in src/agents/planner.ts writes tells Tirion to "Work in the patient checkout at <repoPath>, on branch <branch>". On the laptop night of Dec 17, J01 spent its full 10 minutes twice and ended with no change in the worktree. Make the job prompt accurate and short, and let a dry run pick which kinds of jobs it plans.

1. In toJob, replace the location line with: "Your current directory is a git worktree of the patient, already on branch <branch>. Work only here: do not cd to another checkout, do not switch branches, and do not commit; the Surgeon commits your changes." Drop repoPath from the prompt.
2. Add per-concern guidance lines to the prompt, one or two lines each, written for an npm library:
   - security and deps: change package.json (and package-lock.json if it exists) to a version that clears it, install with the command in LAZARUS_PATIENT_INSTALL_COMMAND when set (else npm install), then check with the done condition's command. Do not touch source files unless the new version breaks a test.
   - tests: run the test command in LAZARUS_PATIENT_TEST_COMMAND when set (else npm test), fix the code or the test that is wrong, and do not delete or skip tests.
   - build, smells, bugs: keep the change minimal and covered by the existing tests.
   For every concern add: "Do not create files in the repository root, do not commit node_modules, coverage or .nyc_output, and stop as soon as the done condition holds."
3. Add LAZARUS_PLAN_CONCERNS, a comma list of concerns (build, tests, security, deps, smells, bugs). When set, planJobs keeps only those concerns, in the normal order, before the job cap and before ids are given, so ids stay J01, J02 and so on. Unknown names are ignored; an empty result after filtering keeps the full plan and logs nothing new. When unset, the plan is unchanged.

Tests with fakes only: the prompt names no checkout path and says the worktree line; each concern gets its guidance; LAZARUS_PLAN_CONCERNS=security,deps keeps only those with ids from J01; unknown names are ignored; unset keeps today's plan.

Keep it under 200 lines. Touch only src/agents/planner.ts, its test and one README line. Do not touch planner-agent.ts, night.ts or the verifier.
