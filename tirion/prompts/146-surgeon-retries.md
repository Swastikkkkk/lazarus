Stop the Surgeon from losing time. In the night of Dec 22 Tirion ran for 92 minutes, 75 of them waiting on the model and 10 on one hung command. Change src/agents/surgeon.ts, src/agents/planner-agent.ts and their tests only. Start writing code right away.

surgeon.ts
1. The prompts tell Tirion to use LAZARUS_PATIENT_TEST_COMMAND and LAZARUS_PATIENT_INSTALL_COMMAND, but buildTirionEnv never passes them, so Tirion saw empty values and ran the wrong commands. Add exactly these two names to the allowlist.
2. A retry should not repeat a model that just failed. When attempt is 2 or more, start at the model after the one the attempt before it ended on, going around the list, and skip stalled models as today. Remember the last model per job in the same state folder and the same way as the stalled models, scoped by run id. With one model, or nothing remembered, behave as today. The jsonl name keeps the model's real position (-m2 for the second model).
3. When a try ends with a throttle signal such as recovery_exhausted but the worktree already has changes, do not clean them away for the next model: return the execution, so the night commits and verifies the work, which takes seconds. With a clean worktree, move on to the next model as today. Log surgeon.kept_partial_work with the model, profile, seconds and reason.

planner-agent.ts
4. planJobsWithMode asks the fallback model again only when the runner failed. Do the same when the first model's reply was not valid JSON, was not a JSON array, or left no valid job. When LAZARUS_AGENT_FALLBACK_MODEL is empty or the same as the first model (only one of five models answered that night), ask the first model once more in these three cases; after a failed runner with no other model, keep the first result as today. Never more than one extra call.

Tests for every point, with fakes only: both env names pass and SONAR_TOKEN and JIRA_API_TOKEN still do not; rotation on attempt 2, the wrap-around, a stalled next model, one model only; changes kept after recovery_exhausted and a clean worktree moving on; the fallback model used after invalid JSON and its plan accepted, and the first fallback plan kept when both fail.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
