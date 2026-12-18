Implemented the skipped-build fix.

- `src/agents/triage-agent.ts`: install/build failures now use `ok === false` in both risks and summary generation. A skipped build with `exitCode: null` no longer creates a risk or `"build"` focus.
- Searched all `src/` build/install handling; nurse, vitals, planner, and summary paths already used the `ok` flag, so no other changes were needed.
- `test/agents/triage-agent.test.ts`: added coverage for skipped builds/installs and exit-code `2` failures.

**Verification**
- Changed tests: **50 passed**
- Full suite: **770 passed, 0 skipped**
- `npm run build`: passed
- `npm test`: passed
- `npm run test:coverage`: passed
- `npx tsc --noEmit`: passed
- Line coverage: **96.4% overall**; **98.61%** for `src/agents/triage-agent.ts`