All tests pass (603), TypeScript type check passes, build passes, and coverage is maintained at 93.45% statements overall.

**Summary of changes:**

**src/agents/planner-agent.ts:**
- Added `PlanJobsWithModeDeps` interface with optional `runnerFor` factory (defaults to `omegaRunner`)
- Modified `planJobsWithMode` to accept `deps` parameter
- Implemented fallback model retry logic: when first attempt fails with "model runner failed" or "omega runner unavailable", reads `LAZARUS_AGENT_FALLBACK_MODEL`, logs `planner.retry` event, and retries with the fallback model
- The `planner.path` event now reports the model that produced the returned plan (fallback model when retry succeeds)

**test/agents/planner-agent.test.ts:**
- Added 6 new tests for the fallback model retry behavior:
  1. Retries with fallback model when first runner fails with "Model stream stalled"
  2. No retry when `LAZARUS_AGENT_FALLBACK_MODEL` is unset
  3. Keeps first result when both runners fail
  4. Does not call `runnerFor` when first try succeeds
  5. No retry in deterministic mode
  6. No retry when fallback model equals first model

All 51 planner-agent tests pass, and the full 603-test suite passes.