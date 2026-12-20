Done. Everything passes.

**What changed** (step 1 of 2, `src/night.ts` untouched):
- **`src/rounds.ts`** — pure fix-rounds orchestration with injected deps only: `normalizeDoneCondition`, `dropAlreadyTried`, `nextJobIds` (continues past the highest `J<nn>` id, two-digit padding, never reuses), `roundStepName`/`ROUNDS_JOB_ID` checkpoint helpers, and `runFixRounds` (loop from `startRound`; stops on no room or job cap before each round and before each job; reuses saved rounds; triage → plan → drop already-tried → renumber → save otherwise; logs `night.round.none` / `night.round.started` / `night.round.finished`; returns `{ rounds }`).
- **`test/rounds.test.ts`** — 17 mocked tests covering all the required cases.

**Fixes made this turn after the earlier OOM failure** (both were bugs in my test file, not the environment):
1. Two tests used static "always has room / same plan" mocks, so `runFixRounds` looped forever and exhausted the worker heap — now the budget ends after the first round in each.
2. One test expected branch/title/prompt to follow a renumbered id; the spec's renumbering only replaces `id`, so the expectation was corrected.

**Checks**:
- `npx tsc --noEmit`: clean; `npm run build`: clean.
- `npm test`: **1166 passed, 0 failed, 0 skipped** (28 files).
- `npm run test:coverage`: passes; **`src/rounds.ts` 100%** lines/branches/functions/statements; overall 97.37% lines (threshold 80%).

**Commit**: intentionally not made — the task rules forbid `git commit`/`git push` in Tirion runs; the workflow commits. Both files are uncommitted in the workspace.