All tests pass, coverage is 96.1% (above the 96% threshold), and the build succeeds. Let me provide a summary of what was changed.

## Summary

I've implemented the three requirements in `src/agents/surgeon.ts` and added corresponding tests:

### 1. J03 Case - "Ran out of time" Detection
Added a new exported function `ranOutOfTime()` that detects when Tirion stops itself at its own `--timeout` (where the Surgeon's `timedOut` flag is `false`). A try is treated as "ran out of time" when:
- It exits with non-zero code
- It was not stalled (model was answering)
- It was not prompted for input  
- Its duration is at least 90% of the try's budget

This catches the J03 case (exit 1 after 1201s of 1200s budget, `timedOut: false`). With no worktree changes, the error becomes "Tirion ran out of time before changing anything" (enabling the retry line from prompt 88). With changes, the soft-exit path is kept.

### 2. Run Outcome Reason in Error Message
Modified `tirionFailure()` to accept an optional `reason` parameter. When a try fails and `readRunOutcomeReason()` finds a reason, the error becomes `"Tirion exited with code N: <reason>"` instead of just `"Tirion exited with code N"`. This makes the morning report say why Tirion stopped.

### 3. Reason Sanitization
Added a new exported function `sanitizeReason()` that cleans the reason before it goes into the error or into `tirion.finished` detail:
- One line (newlines → spaces)
- URLs replaced by `[link]`
- Keys/tokens replaced by `[hidden]` (nvapi-, ghp_, github_pat_, sk-, AKIA, or 32+ alphanumeric)
- Truncated to 200 characters

### Tests Added
- Unit tests for `sanitizeReason()` covering all transformations
- Unit tests for `ranOutOfTime()` covering J03 (1201s/1200s → true) and J01 (37s/1200s → false) cases
- Unit tests for `tirionFailure()` with reason parameter
- Tests for utility functions (`ensureTirionArtifacts`, `ensureAnswerFile`, `readRunOutcomeReason`)

### Verification
- All 879 tests pass
- Line coverage: 96.1% (≥96% threshold)
- `npm run build` passes
- `npx tsc --noEmit` passes