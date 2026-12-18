All tests pass. Let me provide a summary:

## Summary

I've implemented the requested changes:

### 1. `src/agents/surgeon.ts` - Soft Exit Logic
- Added `readRunOutcomeReason()` function to read the `run_outcome` reason from the Tirion jsonl file
- Added soft exit handling in `runSurgeon()`: when Tirion exits non-zero without timeout or input prompt, and the worktree has changes:
  - Commits the changes normally
  - Logs a `tirion.incomplete` event with `{ exitCode, reason }` (where reason comes from the jsonl file, or `null` if missing/unreadable)
  - Continues to the Verifier (the `tirion.finished` event is still logged)
- Timeout and input prompt still fail the job as before, even with changes
- Checkpoint recovery works as before - a resumed night finds the commit already done

### 2. `src/agents/planner.ts` - New Prompt Line
- Added the line: `"Do not run the patient's whole test suite; the Verifier runs it after you. Run at most the one or two test files that cover what you changed."` before the "Change only what this job needs" line in every job prompt

### 3. Tests Added
- **Surgeon tests** (6 new tests):
  - Soft exit with changes commits and logs `tirion.incomplete` with reason from jsonl
  - Soft exit without changes fails
  - Timeout with changes fails
  - Input prompt with changes fails
  - Missing jsonl gives reason `null`
  - Uses last `run_outcome` reason when multiple exist
- **Planner test** (1 new test):
  - Verifies the new prompt line is present in every job's tirionPrompt

### Verification
- All 765 tests pass
- Overall line coverage: 96.39% (above 96% threshold)
- `npm run build` and `npx tsc --noEmit` pass without errors