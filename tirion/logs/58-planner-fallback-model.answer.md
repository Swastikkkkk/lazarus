The build passes. The fallback model retry feature is already fully implemented in the codebase:

**Summary of what's implemented in `src/agents/planner-agent.ts`:**
1. `PlanJobsWithModeDeps` interface with optional `runnerFor` factory (defaults to `omegaRunner`)
2. First try uses `options.plannerRunner` or `await runnerFor(env)`
3. On fallback with "model runner failed" or "omega runner unavailable" reason, reads `LAZARUS_AGENT_FALLBACK_MODEL` 
4. Logs `planner.retry` event with `{ from, to, reason }` when retrying
5. Retries with fallback model via `runnerFor({ ...env, LAZARUS_AGENT_MODEL: fallbackModel })`
6. Uses retry result only when its path is not "fallback"; otherwise keeps first result
7. `planner.path` event reports the model that produced the final plan (fallback model when retry succeeds)

**Tests in `test/agents/planner-agent.test.ts` (6 tests covering all scenarios):**
- Retries with fallback model when first runner fails with "Model stream stalled"
- No retry when `LAZARUS_AGENT_FALLBACK_MODEL` is unset
- Keeps first result when both runners fail
- Doesn't call `runnerFor` when first try succeeds
- No retry in deterministic mode
- No retry when fallback model equals first model

All 619 tests pass, TypeScript compiles cleanly, and the build succeeds.