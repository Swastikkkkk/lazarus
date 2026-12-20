All checks pass. Per the task rules ("Do not run git commit or git push. The workflow commits."), the two modified files stay uncommitted for the workflow — that's the intended state.

## Done

**What changed** (`src/night.ts`, `test/night.test.ts` only):

1. **`readWatchMinutes(env)` at the start of `runNight`** next to the surgeon/after-vitals budgets, so an invalid `LAZARUS_WATCH_MINUTES` rejects the night before checkout, triage or any job.
2. **Watch wiring after `runFixRounds`**: the fix-round deps were extracted into `buildRoundDeps(start)`, reused by the watch's `fixRound`, which runs one more pass starting at the next round number (new `lastPlannedRound` helper reads the highest saved `round-<n>` plan, so a resumed night never plans a round twice) and returns how many new jobs it planned. `check` runs `context.steps.triage` without checkpoints, sums the npm-audit severity counts, takes the SonarQube issue count from vitals (`issues.length` when `status: "ok"`), and reads the remote head via `git ls-remote origin <targetBranch>` in the patient checkout (first hash; non-zero exit fails the check, which `runWatch` logs as `night.watch.failed`). `waitMinutes: watchMinutes`, `sleep: options.sleep ?? sleepMilliseconds` (new injectable `NightOptions.sleep`, default a real setTimeout promise), `log` via `context.logger.log` with agent `night`, `minutesLeft` whole minutes to the deadline.
3. **Skip rules**: no watch when the night stopped at `NIGHT_MAX_JOBS`; the room check is `deadline - now > watchMinutes + afterVitalsMinutes + needMinutes`; when a watch runs it ends only when the deadline is near, and the night's reason becomes `deadline`.
4. **Summary**: `watches` and `changes` added to `NightSummary` and thus `night.finished`; `countJobs`' Omit updated accordingly.

**Tests**: existing tests keep passing — the shared test env gets `LAZARUS_WATCH_MINUTES: "100000"` (no room to watch) and `execute` injects a sleep that resolves at once. Four new mocked tests: empty fix round + room logs `night.watch` entries, finishes `deadline`, counts watches; a new advisory starts a fix round that merges a job (round 2, `changes: 1`); invalid `LAZARUS_WATCH_MINUTES` stops before the first job; resume during a watch goes back to watching without replanning the saved round.

**Verification**: `npx tsc --noEmit` clean; `npm run build` exit 0; `npm test` **1184 passed, 0 failed, 0 skipped** (28 files); `npm run test:coverage` passes — overall 97.21% lines (threshold 80%); touched files: `src/night.ts` 92.00% lines / 81.27% branches, `src/rounds.ts` unchanged at 100%.