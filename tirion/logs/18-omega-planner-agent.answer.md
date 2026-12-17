All checks pass — 351 tests, build, and coverage (branch coverage of planner-agent.ts now 91.01%, above the 90% bar). Per your instructions I did not commit; the workspace holds the changes for the workflow.

**Files added**
- `src/agents/planner-agent.ts` — `read_vitals` tool, Planner agent, `planJobsWithAgent`, `resolvePlannerMode`, `omegaRunner`, `planJobsWithMode`
- `test/agents/planner-agent.test.ts` — fake-runner unit tests; plus 4 wiring tests in `test/night.test.ts`

**Files changed**
- `src/agents/planner.ts` — added `OmegaAgentRunner` type and `env`/`plannerRunner` on `BuildPlanOptions`
- `src/night.ts` — default planner step is now `planJobsWithMode`; `NightOptions.plannerRunner` plumbed to the step
- `vitest.config.ts` — per-file threshold `src/agents/planner-agent.ts: lines 90, branches 90` (no exclusions)

**Omega signatures used** (read from `node_modules/@future-agi/omega-core/dist/framework.d.ts`, re-exported by omega-sdk):
- `agent(options: DefineAgentOptions): OmegaAgent` — `{ id, name, instructions, tools }`
- `tool(definition: OmegaToolDefinitionInput<TInput, TOutput>): ToolDefinition` — `{ name, description, execute }`, no `inputSchema` (argument-less tool)
- `runAgent(agentLike: OmegaAgent | DefineAgentOptions, input: OmegaRunValue, options?: RunAgentOptions): Promise<RunOutput>` — injected via `OmegaAgentRunner = (agent, input) => Promise<Pick<RunOutput, "content">>`

**Behavior**: agent path validates model jobs against the deterministic candidates (id from vitals, kind matches candidate concern, non-empty title, finite priority, no `.github/`/`tirion/`/`docs/`, no duplicates), orders by priority, falls back to `planJobs` on missing runner / invalid JSON / no survivors / runner failure, and logs a `planner.path` event (`PLANNER_MODE=agent` default when `NVIDIA_API_KEY` is set, `deterministic` otherwise).

**Results**: `npm run build` ✅, `npm test` ✅ (351 tests, 16 files), `npm run test:coverage` ✅ — planner-agent.ts: 96.42% lines, 91.01% branches, 100% functions.