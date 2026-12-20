Fix rounds, step 2 of 2: wire src/rounds.ts (runFixRounds, landed in 123a1) into the night. Change src/night.ts and test/night.test.ts only. Start writing code right away.

1. In runNight, after the second pass and before the "after" vitals, call runFixRounds with:
   - hasRoomForTry: the same deadline check the main loop uses (deadlineMs minus now leaves needMinutes).
   - underJobCap: attempted jobs (first plan plus every round's jobs) below NIGHT_MAX_JOBS.
   - triage: context.steps.triage on the patient without checkpoints (like the after-vitals call), so a saved plan or vitals are not reused.
   - plan: context.steps.planner (or the function planOnce uses) without checkpoints, from those vitals.
   - triedDoneConditions: normalized done conditions of the first plan's jobs and of every saved round's jobs.
   - existingIds: ids of the first plan's jobs and every saved round's jobs.
   - loadRound / saveRound: checkpoints under jobId ROUNDS_JOB_ID and step roundStepName(round), with the jobs as the record's data; a resumed night finds them.
   - runJob: the same function the main loop uses for one planned job (runPlannedJob), so pre-check, attempts and no_safe_fix work the same.
   - secondPass: the same retry the night's second pass does, for the given jobs only.
   - outcome: merged, needsHuman and noSafeFix counts for the given jobs from the checkpoints.
   - log: context.logger.log with agent "night".
   - startRound: one more than the highest saved round that has a night.round.finished, or 1.
2. If a round's plan crashes (triage or planner throws), log night.round.failed { round, reason } and go on to the after vitals; never crash the night.
3. countJobs and attemptedJobs include the round jobs saved in the checkpoints. Add rounds (from runFixRounds) to the NightSummary and night.finished. The night's reason stays as today unless the deadline stopped a round, then "deadline".
4. Existing tests that count steps.triage calls must keep passing: give them a planner that plans no new jobs in a round, or update the expected count only where a round really runs.
5. Tests with mocks: a night whose first plan finishes early runs a round with one new job and merges it; the summary counts it and rounds is 1; a round whose triage throws logs night.round.failed and the night finishes; a resumed night with a saved round-1 plan runs those jobs without calling the planner again.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
