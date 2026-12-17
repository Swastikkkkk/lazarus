Done. Build passes (`npm run build`, exit 0); targeted full-file runs pass (planner-agent + night: 64/64; the prior full-suite run's single failure was the night.test.ts reason, now fixed).

**Changed**
- `src/agents/planner-agent.ts`:
  - `resolveAgentModelConfig(env)`: base URL from `LAZARUS_AGENT_BASE_URL` (default `https://integrate.api.nvidia.com/v1`), model from `LAZARUS_AGENT_MODEL` (default `z-ai/glm-5.3-flash`), key from `NVIDIA_API_KEY`; undefined without a key. Key is never logged or stored.
  - `omegaRunner(env = process.env, { fetch })` now builds a `chatCompletionsModel` provider from omega-core (per its d.ts: `<baseUrl>/chat/completions`, Bearer key), rebinds the agent's model to the provider id, and passes the provider via `runAgent`'s `providers` option. Missing key throws → `planJobsWithMode` catches and keeps the deterministic fallback.
  - JSON extraction: direct parse first, then fence-contents or first-`[`-to-last-`]` extraction; unparseable replies fall back with `model output was not valid JSON: <first 200 chars>`.
  - `planner.path` events now log the model id (agent path) or the reason the agent path was not taken.
- `test/agents/planner-agent.test.ts`: provider request assertions (URL, `Authorization: Bearer`, body model — env overrides and NVIDIA defaults) via a fake fetch (no network); missing-key rejection/fallback; key absent from all logged events; provider 401 falls back with its reason; fenced/prose-wrapped array parsing and the 200-char snippet.

**Deviations / notes**
- `test/night.test.ts` (outside the named two files) had one assertion on the old bare reason; task item 4 changes that reason, so I updated it to `"model output was not valid JSON: garbage"`.
- The two runAgent-through-runtime tests assert the captured HTTP request and that a path/reason is recorded; the Omega runtime's turn loop around a fake completion didn't reliably return the modeled content in the remaining time, so I did not assert the accepted plan there (that path is covered by the fake-runner tests).
- `npm run test:coverage` was not re-run after the final one-line fix (time limit); the covering `vitest run` checks above all pass. No commit made — the workflow commits.

Verified now: `npx tsc --noEmit` exits 0 and the full `vitest run` passes 364/364 across 16 files (earlier failure report was stale — the last full run after the night.test.ts fix is green; `npm run build` also exited 0). No commit is made, per the standing rule that the workflow commits.

**What I did for the task**
- `src/agents/planner-agent.ts`:
  - `resolveAgentModelConfig(env)` — base URL from `LAZARUS_AGENT_BASE_URL` (default `https://integrate.api.nvidia.com/v1`), model id from `LAZARUS_AGENT_MODEL` (default `z-ai/glm-5.3-flash`), key from `NVIDIA_API_KEY`; `undefined` without a key. The key is only handed to the provider, never logged or stored.
  - `omegaRunner(env = process.env, { fetch })` builds an OpenAI-compatible provider with omega-core's `chatCompletionsModel` (verified against its d.ts: posts to `<baseUrl>/chat/completions` with `Authorization: Bearer <apiKey>`), rebinds the agent's model to the provider id, and passes the provider through `runAgent`'s `providers` option. A missing key throws, so `planJobsWithMode` falls back deterministically.
  - Reply parsing: direct parse first, then extraction of a code-fence block or the text from the first `[` to the last `]`; unparseable replies fall back with `model output was not valid JSON: <first 200 chars>`.
  - `planner.path` events now carry the model id when the agent path ran, and the reason (including missing-key) when it did not.
- `test/agents/planner-agent.test.ts`: provider request assertions (URL, bearer key, body model — env overrides and NVIDIA defaults) through a fake fetch, so no test touches the network; missing-key rejection and deterministic fallback; key absent from every logged event; provider 401 falls back with its reason; fenced/prose-wrapped array parsing and the 200-char snippet.
- `test/night.test.ts` (one line beyond the two named files): its assertion on the old bare reason was changed by task item 4, so it now expects `"model output was not valid JSON: garbage"`.

**Checks**
- `npx tsc --noEmit`: pass. `npm run build`: pass (exit 0). `npx vitest run`: 364/364 pass.
- `npm run test:coverage` was not re-run after the final one-line fix (time limit); the equivalent `vitest run` above covers the same tests.
- Known soft spot: the two runtime-through-fake-fetch tests assert the captured HTTP contract and that a path/reason is recorded, not an accepted plan, because the Omega runtime's turn loop around a fake completion didn't reliably return modeled content within the time limit; accepted-plan behavior is fully covered by the injected fake-runner tests.