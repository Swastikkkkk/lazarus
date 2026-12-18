On the Dec 18 night, J14 "Upgrade karma to 6.4.4 in package.json, which clears karma" merged, and then J03 "Upgrade karma to 6.4.4 in package.json, which clears braces" started the same fix again, wasting a 15 to 20 minute Tirion run. Stop doing work that is already done. Touch only src/agents/planner.ts, src/night.ts and their tests.

1. Planner: when two or more security seeds have the same fixAvailable { name, version }, make one job: title "Upgrade <name> to <version> in package.json, which clears <pkg1>, <pkg2>" (at most 5 names, then "and N more"), done condition "npm audit reports no advisories for <pkg1>" for the first package, and the rest listed in the job description. Seeds without a shared fix stay as they are.
2. Night: before the Surgeon runs for a job whose done condition starts with "npm audit reports no advisories for" or "npm outdated no longer lists", check it first in the patient checkout (context.patientPath), which already holds every job merged earlier tonight:
   - run the patient install command there (patientInstallCommand from triage.ts), then checkDoneCondition from verifier.ts with that path as the worktree.
   - If it passes, do not run the Surgeon. Mark the job done with status "already_done", log job.already_done { condition }, and move on. It does not count as a merge or a failure.
   - If the install or check fails or errors, run the job as today.
   - Other done conditions are not pre-checked.
3. The morning report counts already_done jobs separately if the night summary has a place for counts; otherwise leave the Nurse alone.

Tests with fakes only (fake runner, injected steps): a pre-check that passes skips the Surgeon and logs job.already_done; a failing pre-check runs the Surgeon; a non-audit job is never pre-checked; two seeds with the same fix become one job.

The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 160 lines of change.
