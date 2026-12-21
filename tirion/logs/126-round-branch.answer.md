Done. Everything is verified and the two modified paths are intentionally left uncommitted — the standing rules for this repo say the Tirion workflow commits, never the run itself.

**What changed**

- `src/rounds.ts` — renumbering a round's jobs no longer keeps the planner's stale fields. `assignJobIds` now:
  - gives each job the branch name the planner gives a job with its new id, via a new exported `jobBranch(id)` helper (`lazarus/job-<id>`, mirroring the planner's naming — the planner has no exported helper to reuse and `planner.ts` is out of scope);
  - renames every whole-token reference to the planner's original id in any field — `dependsOn` entries, prompt text, titles, nested `sonarIssues`, any other field — in one simultaneous pass (old→new map, longest-token-first, no chaining), so nothing a renumbered job carries can still name the id it was planned under. This is what caused the Night 6 failure: J03 renumbered to J07 but kept `lazarus/job-J03`, colliding with an existing worktree.
- `test/rounds.test.ts` — updated the existing renumbering test (its old expectation encoded the bug: "keeps every other field" including the old branch), and added:
  - `jobBranch` unit test;
  - planned J03 renumbered to J07 → branch `lazarus/job-J07`, and the surgeon receives that branch;
  - a job depending on J03 → `dependsOn: ["J07"]` after renumbering (sonar findings pass through untouched);
  - ids and branches never collide with the night's earlier jobs, and no serialized renumbered job names an original id.

**Checks (all pass)**

- `npx vitest run test/rounds.test.ts`: 32 passed, 0 skipped.
- `npm run build`: clean. `npm test`: **1200 passed, 0 failed, 0 skipped** (28 files). `npm run test:coverage`: thresholds met. `npx tsc --noEmit`: clean.

**Coverage of touched files**: `src/rounds.ts` — 100% lines, 98.03% branches (the one uncovered branch is the defensive `?? token` fallback in the rename replacer, unreachable because the pattern is built from exactly the rename keys). Overall line coverage 96.86%. Nothing remains outstanding.