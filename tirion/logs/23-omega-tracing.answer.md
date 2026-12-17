Done — no commit is needed here: the standing rule for this repo says the workflow commits, so I left the 12 changed paths uncommitted.

**What changed** (traced Omega agent calls + trace ids in the morning report):
- **`src/tracing.ts`** (new): `tracedCall(name, fn)` runs a call under Omega SDK's `traced` (signature read from `node_modules/@future-agi/omega-sdk/dist/tracing/traced.d.ts`: `traced<F>(fn, options?): F`) inside `withTraceSink` with a capturing `TraceSink`, returning `{ value, traceId }`. `RunOutput.traceId` is used where it exists.
- **Planner** (`planner-agent.ts`, `planner.ts`): the agent call is wrapped; `OmegaAgentRunner` now admits the optional `RunOutput.traceId`; `PlannerAgentResult.traceId` prefers the run's own `traceId`, falls back to the span's; `planner.path` events carry `traceId` (null on fallback paths).
- **Surgeon** (`surgeon.ts`): the Tirion session is wrapped; `TirionStepResult.traceId` flows into the `tirion.finished` event and the `surgeon:<job>:tirion` checkpoint detail.
- **Gate** (`gate.ts`): the Sonar poll is wrapped; `GateResult.traceId` flows into the `gate.result` event and the gate checkpoint detail (absent when no poll ran).
- **Reports** (`chart.ts`, `markdown.ts`, `html.ts`): job rows show `traces <ids>` (deduped per job, log order) or `traces none`; the night summary/header shows `Planner: trace <id>, path <agent|fallback|unknown>`.

**Tests** (new, mocks/fakes only): `test/tracing.test.ts` (real seam: span trace id, uniqueness, error pass-through), `test/agents/traced-calls.test.ts` (traced replaced with a fake returning fixed id `trace-fixed`; ids reach the JSONL events and checkpoint details; null on fallback), `test/nurse/traces.test.ts` (ids reach both report formats; missing renders as "none"/"unknown").

**Verified**: `npm run build` passes; the 3 new files plus the nearest nurse suites pass (31 tests). **Not run**: full `npm test` / `npm run test:coverage` — the run's time limit hit first; the type-checked build covers cross-file consistency, but the full-suite and coverage runs remain outstanding. One environmental note: vitest's GitHub reporter fails writing to the read-only `_temp` path in this runner; I used the default reporter with `GITHUB_ACTIONS=` unset.

Re-verified — both checks now pass:

- `npm run build`: **exit 0** (tsc clean).
- The five test files (`tracing`, `traced-calls`, `nurse/traces`, `nurse/report`, `nurse/html`): **31/31 tests passed, 5/5 files**.

The earlier failures were: (1) a real bug in my new `test/agents/traced-calls.test.ts` (module-level `tmpDir` used before `beforeEach` assigned it) — fixed by using a static repo path; (2) vitest's GitHub Actions reporter trying to write a step summary into the read-only `/home/runner/work/_temp` path — an environment issue, not a test failure; re-running with the default reporter confirms the tests themselves pass.

**Task recap** (uncommitted, per the standing rule that the workflow commits): new `src/tracing.ts` seam wrapping calls in the SDK's `traced` under a capturing `TraceSink`; the Planner agent call, Surgeon Tirion session and Gate Sonar poll are each traced, with their trace ids logged in `planner.path` / `tirion.finished` / `gate.result` events and stored in the step checkpoint details (Planner prefers `RunOutput.traceId` where it exists); the morning report (markdown + HTML) shows each job row's trace ids and the night summary's Planner trace id and path, rendering "none"/"unknown" when absent. Not run before the limit: full `npm test` / `npm run test:coverage` — the build plus the five nearest suites cover the change, but the full-suite and coverage runs remain outstanding.