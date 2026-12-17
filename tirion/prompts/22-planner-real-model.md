Connect a real model to the Planner agent. Today src/agents/planner-agent.ts calls runAgent from @future-agi/omega-sdk with no model, so a real night always falls back to the deterministic planner, even with NVIDIA_API_KEY set.

The model is served by NVIDIA's OpenAI-compatible chat API at https://integrate.api.nvidia.com/v1 with the key in NVIDIA_API_KEY.

1. Read the type declarations in node_modules/@future-agi/omega-core/dist (framework.d.ts, the OpenAI provider files and RunAgentOptions) and find how to build a ModelProvider for an OpenAI-compatible chat endpoint with a custom base URL and key. Do not guess the API.
2. In planner-agent.ts, build that provider from the environment: base URL from LAZARUS_AGENT_BASE_URL (default the NVIDIA URL above), model id from LAZARUS_AGENT_MODEL (default z-ai/glm-5.3-flash), key from NVIDIA_API_KEY. Pass it to runAgent through its providers option and set the agent's model to match. Never log or store the key.
3. The default omegaRunner uses this provider. Tests still inject a fake runner or a fake provider; nothing in the tests calls the network.
4. A dry run logged "model output was not valid JSON". Before parsing, take the JSON out of the reply when the model wraps it in a code fence or adds text around it. When it still does not parse, put the first 200 characters of the reply in the fallback reason.
5. Log in the planner.path event which model id was used, or why the agent path was not taken.

Tests: the provider gets the base URL, model id and key from the environment; a missing key keeps the deterministic fallback; the key never appears in a logged event; a provider error falls back with its reason.

Keep the change under 300 lines and touch only planner-agent.ts and its test file.
