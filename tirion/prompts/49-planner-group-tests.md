Prompt 46 made the planner merge security seeds that share the same fixAvailable into one job, in src/agents/planner.ts, but added no tests. Touch only test/agents/planner.test.ts. Under 100 lines.

Read the grouping code in src/agents/planner.ts first and reuse the existing helpers in test/agents/planner.test.ts. Add three tests:
- two security seeds with the same fixAvailable (for example karma 6.4.4) become one job whose title names both packages.
- six packages sharing one fix: the title ends with "and N more" exactly as the code writes it.
- two seeds with different fixAvailable values stay two jobs.

Run npx vitest run test/agents/planner.test.ts first, then the whole suite. Everything must pass, with no skipped tests.
