On the laptop night of Dec 17 the real Planner model answered, but every one of the 23 jobs was dropped with "has no finite priority", so the night fell back to the deterministic plan. The model gives priority as a string or leaves it out.

In src/agents/planner-agent.ts:
1. System prompt: say priority is an integer where 1 runs first, and show one example object {"id":"J01","kind":"build","title":"...","priority":1}.
2. Validation: accept a priority that is a number or a string that parses to a finite number. When it is missing or does not parse, use the entry's position in the model's array (1-based) and keep the job. Drop a job only for the other existing rules.
3. Log in planner.path how many priorities were filled from position.

Tests with fakes only: string priority "2" is accepted; missing priority keeps array order; a mix sorts by priority with ties in model order; the other drop rules still drop.

Keep it under 150 lines. Touch only planner-agent.ts and its test.
