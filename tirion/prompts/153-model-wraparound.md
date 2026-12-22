One gap in the Surgeon's model rotation. Change src/agents/surgeon.ts and test/agents/surgeon.test.ts only. Start writing code right away.

executeTirionStep starts a retry at the model after the last one, but its loop runs only to the end of the list. With nvidia|A, nvidia2|A, groq|B, a third try starts at groq|B, and when that fails fast the try ends although the first two models were never asked.

1. Every try can visit each model once: start at startIndex, go around the list, stop after models.length entries. "Is there a next model" (today index + 1 < models.length, in the quick-failure and the throttle branch) means an entry this try has not visited yet and that is not stalled. Skip an entry that is stalled, except when every model is stalled, where the behaviour stays as today.
2. The jsonl name keeps the model's position in the list (-m1, -m2, ...).
3. A first try on a fresh list behaves exactly as today.
4. Fix the indentation of that loop body.

Tests: start at the last model, quick failure, then the first model succeeds; all fail once and none is asked twice; a stalled model is skipped on the way around; the throttle branch wraps too. Every existing test passes unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
