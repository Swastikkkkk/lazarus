Prompt 32 (Triage as an Omega agent) landed with two problems. Fix both, nothing else.

1. Two tests in test/night.test.ts now time out after 5 seconds: "PLANNER_MODE=deterministic skips the agent runner" and "PLANNER_MODE=agent runs the injected runner and logs the agent path". The night runs the triage diagnosis with the default Omega runner when no triage runner is injected, so these tests wait on a real model call. Fix it in the code, not by raising timeouts:
   - When PLANNER_MODE is "deterministic", the triage diagnosis also skips the model and uses the deterministic diagnosis with reason "agents disabled by PLANNER_MODE=deterministic".
   - When no NVIDIA_API_KEY is set, fall back at once without building a runner.
   - The night tests that inject a plannerRunner keep working without a real network call. Add a triage runner fake where a test needs the agent path.
2. test/agents/triage-agent.test.ts has it.skip("logs triage.diagnosis event"). Skipped tests are not allowed in this repo. Make it a real passing test: inject a fake logger that records events in memory, or await the logger write properly. Do not delete the test.

Then the whole suite must pass with npm test and coverage must stay at or above the current level.

Keep it under 150 lines. Touch only src/agents/triage-agent.ts, src/night.ts and their tests.
