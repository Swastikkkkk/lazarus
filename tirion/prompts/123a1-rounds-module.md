Fix rounds, step 1 of 2: only the new module and its tests. Do not touch src/night.ts in this run (step 2 wires it in). Start writing code right away; the design is settled below.

Create src/rounds.ts and test/rounds.test.ts.

1. Pure helpers, exported:
   - normalizeDoneCondition(text): trimmed and lower-cased.
   - dropAlreadyTried(jobs, triedDoneConditions): removes jobs whose normalized doneCondition is in the set.
   - nextJobIds(existingIds, count): continues J-numbering from the highest existing id (J14 gives J15, J16 ...), zero-padded to two digits like the planner's ids, never reusing an id.
   - roundPlanCheckpoint helpers: roundStepName(round) returns "round-<n>"; the round's plan is saved under the checkpoint jobId "rounds" with that step and the jobs as data.
2. runFixRounds(deps): an orchestrator with injected dependencies only (no imports of night.ts):
   deps = { hasRoomForTry(): boolean, underJobCap(): boolean, triage(): Promise<vitals>, plan(vitals): Promise<{ jobs }>, triedDoneConditions(): Set<string>, existingIds(): string[], loadRound(round): Promise<jobs | undefined>, saveRound(round, jobs): Promise<void>, runJob(job): Promise<void>, secondPass(jobs): Promise<void>, outcome(jobs): { merged, needsHuman, noSafeFix }, log(event, detail): Promise<void>, startRound: number }.
   Loop from startRound: stop when !hasRoomForTry() or !underJobCap(). If loadRound(round) returns jobs, reuse them (a resumed night); otherwise triage, plan, dropAlreadyTried, renumber with nextJobIds, and saveRound. If no jobs remain, log night.round.none { round } and stop. Otherwise log night.round.started { round, jobs: ids }, runJob each (checking hasRoomForTry and underJobCap before each), secondPass(round jobs), log night.round.finished { round, ...outcome(jobs) }, then the next round. Return { rounds } (rounds that ran jobs).
3. Tests with mocks: the helpers (normalization, dropping, id continuation past J09 and J14, no reuse); runFixRounds plans 2 new jobs and drops one already tried; ids continue; a round with no jobs logs night.round.none and stops; no room stops before planning and before a job; the job cap stops; a saved round is reused without calling triage or plan; the return count.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
