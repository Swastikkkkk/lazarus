**Done.** All checks pass: `npm run build`, `npm test` (434 tests), and `npm run test:coverage` (94.49% statements coverage).

**Changes:**
- **src/agents/planner-agent.ts** (+41/-5): Updated system prompt to specify priority as integer where 1 runs first with example; validation now accepts number or string priorities that parse to finite numbers; missing priority uses 1-based array position; tracks `filledFromPosition` in result and logs it in `planner.path` event.
- **test/agents/planner-agent.test.ts** (+42/-3): Added tests for string priority, missing priority (uses array position), mixed priorities with tie-breaking by model order; updated existing system prompt test to check new example line.

The "no finite priority" drops that caused the Dec 17 failure are fixed — the model's string or missing priorities are now accepted and resolved.