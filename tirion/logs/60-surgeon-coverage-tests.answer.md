Done. Coverage for `src/agents/surgeon.ts` increased from **80.36% → 89.81% lines** (statements 80.07% → 89.67%, branches 66.92% → 75.98%, functions 86.36% → 90.9%).

**Changes made** (only `test/agents/surgeon.test.ts`):
- Added 7 tests for `looksLikeInputPrompt` edge cases (true/false cases per spec)
- Added test for `runSurgeon` when command runner throws (covers catch path, ensures tirion.finished event logged)
- Added 3 tests for checkpoint resume: with stored detail, without detail but with sha, without detail nor sha
- Added test for session reuse (same job/attempt/runId uses stored session)
- Added tests for `gitCommandEnv` and `readSurgeonTimeoutMinutes` edge cases

**Verification**:
- All 634 tests pass (44 in surgeon.test.ts)
- `npx tsc --noEmit` passes
- No skipped or disabled tests
- No changes to `src/` files