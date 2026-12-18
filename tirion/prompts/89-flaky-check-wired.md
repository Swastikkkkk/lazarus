Prompt 87 added the flaky-test check (src/agents/flaky-tests.ts and verifier.ts), but it does not work yet. Fix these, in src/agents/flaky-tests.ts, src/agents/verifier.ts and src/night.ts plus their tests:

1. Prompt 88 changed checkFlakyOnBase to take the real GitRunner type (exitCode number | null). Make sure a null exit code is treated as a failure everywhere in flaky-tests.ts.
2. It never runs in a real night: src/night.ts calls context.steps.verifier without runsDir and runId, so the check is skipped. Pass the night's runs directory and run id the same way the Surgeon gets them for its stalled-models file.
3. The base commit is wrong: HEAD~1 assumes the job made exactly one commit. Use git merge-base HEAD <the night's target branch> (the branch the job worktree was created from), run from the job worktree.
4. The temporary worktree is created from path.resolve(worktreePath, ".."), which is not the patient repo. Run `git worktree add --detach <tmp> <base>` and `git worktree remove --force <tmp>` from the job worktree itself, and put the temporary folder next to the job worktree.
5. Undo the change of `baselineFailedNames !== null && baselineFailedNames.length > 0` to `baselineFailedNames !== null` (both places). With an empty baseline list, a failure whose name could not be parsed would pass silently. Keep the count-based fallback, and in that fallback subtract the count of names the flaky check dropped.
6. Base-run cost: skip the base check (keep today's verdict) when the remaining new failures are more than 5 names, since that is a real breakage, not flakiness.
7. Tests with mocks for each point. The J02 example from prompt 87 (one timing test that fails on base too) must end with the fix passing in a night-level test that goes through night.ts.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
