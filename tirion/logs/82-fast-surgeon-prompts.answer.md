All checks pass. Done — summary:

**Changed** (only `src/agents/planner.ts` + `test/agents/planner.test.ts`):

1. **Grouped non-downgrade security jobs** (`fixGroups` loop): prompt now leads with the direct step *"Set `<fixName>` to `<fixVersion>` in package.json exactly as npm audit suggests, install once, then check the done condition. Do not look up other versions with npm view unless that install fails."*, and the old "This job also clears advisories for: …" note is replaced by *"npm audit expects the other listed packages to clear with this upgrade. Do not chase them one by one; the job is done when the done condition holds."* Titles and done conditions untouched, so ids and planner-agent candidate matching are unchanged.
2. **Downgrade groups and solo packages**: added the line *"Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory."* (downgrade groups keep their existing note; solo jobs get it via `promptNote`).
3. **CONCERN_GUIDANCE** for `security` and `deps`: appended *"Install at most twice. Run npm audit once at the end to confirm, not after every step."*
4. **Every job** in `toJob`: added *"Aim to finish in under 10 minutes. Prefer the change the job title names over research."* right after the test-suite line.

**Tests**: updated the two grouped-job assertions to the new prompt contract, extended the downgrade/solo tests with the lookup-budget line, and added three new tests (budget line in every job, install-cap line in security+deps guidance, ids/titles/done conditions unchanged for the same vitals).

**Verification**: changed tests first, then `npm run build` ✅, `npx tsc --noEmit` ✅, full suite **769 passed / 0 failed / 0 skipped** (25 files) ✅, `npm run test:coverage` exit 0 ✅ — `planner.ts` line coverage **96.82%** (≥ 96%; the 4 uncovered lines are the pre-existing unreachable fallback branch), `planner-agent.ts` 97.05% lines / 93.44% branches (bar is 90), all-files 96.41% lines. No commit made, per the standing rule.