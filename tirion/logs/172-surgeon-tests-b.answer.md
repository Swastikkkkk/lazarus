All checks pass. No commit is made: the task's standing rules say "Do not run git commit or git push. The workflow commits," so the 5 uncommitted paths are left for the workflow as intended.

## What changed

**`src/agents/surgeon.ts`** — `prepareWorktreeInstall` no longer hands the patient's install command the full `buildTirionEnv` (which carried `NVIDIA_API_KEY` etc.). New exported `buildInstallEnv` passes only `PATH` and `HOME`.

**`src/agents/planner.ts`** — the fixed `"about 5 seconds"` in `FAST_SUITE_RULE` is gone. `JobSeed.fastSuite?: boolean` became `fastSuiteSeconds?: number`, the measured `vitals.tests.durationSeconds` flows through `testsGroupSeeds`/`coverageSeeds` into a new `fastSuiteRule(durationSeconds)`, so prompts now read e.g. "The whole suite takes about 7 seconds: …".

**`test/agents/planner.test.ts`** — the fast-suite tests now build the expected line from the measured duration (`fastLine(seconds)`, durations 7 and 60) and assert the old fixed "about 5 seconds" text is gone; the long/unknown-duration test asserts no measured-duration line appears.

**`test/agents/surgeon-retry.test.ts`** (new, 7 tests) — modeled on `surgeon.test.ts` (fake command runner, fake git runner, temp runs dir, fake clock, models `nvidia|model-a nvidia2|model-b`):
1. Attempt 1 uses up its budget on model-a (jsonl `stream_header` + `sess_abc123`, exit 1); attempt 2 calls Tirion with args starting `--resume sess_abc123` and `buildResumePrompt`.
2. Resumed run exiting 1 fast on a clean worktree → `surgeon.resume_failed` logged, next call is model-b without `--resume`.
3. model-a fast-fails on J01 and J02 → `surgeon.model_benched` logged once (count 2, job J02); J03 goes straight to model-b.
4. Install: with `package.json` and no `node_modules` it runs once before Tirion (`surgeon.prepared` ok true, env exactly `{PATH, HOME}`, no `NVIDIA_API_KEY`, while Tirion keeps its key); skipped with `node_modules`; on failure `surgeon.prepared` ok false and Tirion still runs.
5. Broken/foreign-run-id/wrong-type `surgeon-last-model.json` and `surgeon-benched-models.json` are treated as empty (no resume, no bench skip).

## Verification

- `npx tsc --noEmit` — clean; `npm run build` — clean.
- `npm test` — 51 files, **1772 tests passed, 0 skipped** (was 1,765; +7 new).
- `npm run test:coverage` — exit 0, thresholds met; overall 97.83% statements. Touched files: **surgeon.ts 99.08%** stmts / 99.03% branches, **planner.ts 98.97%** stmts / 100% branches.

One environmental note: vitest's GitHub reporter fails with EROFS writing `GITHUB_STEP_SUMMARY` on this read-only sandbox path; I pointed it at `/tmp` locally. It does not affect test results and the real runner's path is writable.