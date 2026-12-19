Prompts 102 and 104 ran at the same time. Prompt 104 changed the planner on purpose: a low or moderate audit finding whose only fix is a downgrade now plans no job and goes to skippedNoSafeFix with reason "only fix npm offers is an older major". Two tests that prompt 102 added still expect the old behaviour and now fail in test/agents/planner.test.ts:

- "security planning edge cases > low/moderate with downgrade fixAvailable object creates 'do not downgrade' job"
- "security planning edge cases > noParentPackages: low/moderate with downgrade fix creates 'do not downgrade' job"

Rewrite those two tests to assert the new behaviour (no job planned, one skippedNoSafeFix entry with the right name, severity and reason) and rename them to match. Change test/agents/planner.test.ts only. Do not change src/.

Run the changed tests first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests.
