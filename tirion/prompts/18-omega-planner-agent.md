Turn the Planner into an Omega agent. Design context is in docs/UPGRADE.md, section 2. Read it first.

Omega packages are installed: @future-agi/omega-sdk exports agent, tool and runAgent (re-exported from @future-agi/omega-core). Before writing any code, read their type declarations in node_modules to confirm the exact signatures. Do not guess them.

Build this in src/agents/planner-agent.ts:
1. Define one tool, read_vitals, that returns the Triage vitals and the open SonarQube issues already collected by the Triage step. The tool takes no arguments and only reads data passed in by the caller. It must not run commands or call the network.
2. Define one agent, the Planner, with a system prompt that says: you order repair jobs for a deprecated npm library; return only a JSON array of job objects with fields id, kind, title, and priority; never invent job ids that are not in the vitals; never include a job that touches .github/, tirion/ or docs/.
3. Export planJobsWithAgent(input, options). options takes a model runner, which is the agent run function from Omega, passed in so tests can replace it. It parses the model output as JSON, validates each job against the same rules the deterministic planner uses, drops invalid jobs and records why, and returns the jobs in order.
4. If the model runner is missing, if the output is not valid JSON, or if no job survives validation, fall back to the deterministic planner in src/agents/planner.ts. Record which path ran (agent or fallback) and why, in the result.
5. Wire it into src/night.ts behind the environment variable PLANNER_MODE. Values: "agent" (default when NVIDIA_API_KEY is set) or "deterministic". Log the planner path to the JSONL log.

Rules:
- Unit tests use a fake model runner that returns fixed strings. No network, no real model call, no real Omega run store writes outside a temporary directory.
- Cover: valid JSON with valid jobs; invalid JSON falls back; jobs that break the rules are dropped; empty result falls back; missing key uses deterministic planner; PLANNER_MODE=deterministic skips the agent.
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.
- Do not add any suppression or exclusion. Do not change the codegen policy rules.
- Keep every existing test passing.
- Keep branch coverage of src/agents/planner-agent.ts at 90% or more.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the files added and changed, the Omega signatures you used, the test count and coverage of planner-agent.ts.
