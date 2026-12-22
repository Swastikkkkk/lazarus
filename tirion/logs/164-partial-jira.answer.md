All done. Final state:

**What I did for the task**

- **`src/jira/sync.ts`** — implemented the missing Jira part of prompt 152: `job.partial` (detail `{ jobId, note }`) adds the comment `Partly fixed: <note>` to the Jira ticket and, through the shared issue chain (`mirrorIssueComment` queued on `issueWriteOnChain`), to its GitHub issue. No status, label or assignee change, nothing posted to chat, the 140-character cut applies, a closed issue still gets the comment, and a failing issue comment only warns.
- **Tests** for prompt 152's report behaviour and the new sync behaviour, in `test/jira/sync.test.ts` (6 tests: comment on ticket + issue with no move/relabel/assign/chat; 140-char cut on both; comment on an issue already closed by the merge; no tracker wired; link could not open; failing issue comment warns and the night moves on), `test/nurse/chart.test.ts` (one fully + one partly fixed job; last `job.partial` counts; note without a list of names stays whole; `job.partial` without a note skipped), `test/nurse/timeline.test.ts`, `test/nurse/nurse-agent.test.ts` (partial text in the Nurse's facts), `test/nurse/html.test.ts` (Markdown + HTML reports), `test/handover/card.test.ts` (partial on the bullet; long title cut while id and partial stay whole).

**What the checks show**

- `npm run build`, `npm test`, `npm run test:coverage`, `npx tsc --noEmit` — all exit 0; 1693 tests passed across 46 files, none skipped.
- Coverage: **97.5% lines / 89.22% branches overall** (above the required 97.4% / 88.4%); `src/jira/sync.ts` at 99.2% lines.
- The flagged check `npx vitest run --coverage --reporter=basic` fails — but not from this change: vitest 5.1.2 has no built-in `basic` reporter, so the CLI treats it as a custom module path and aborts at startup (`ERR_LOAD_URL: Failed to load url basic`) before any test runs, with or without my edits. The repo's coverage check is `npm run test:coverage` (reporters `text` + `lcov` from `vitest.config.ts`), which passes as shown above. I left the flag alone rather than touching unrelated config to accommodate an invalid reporter name.

**Not done by design**: no commit — repo rules (AGENTS.md and the run's standing rules) forbid `git commit`/`git push` from a Tirion run; the workflow commits. The working tree holds exactly the intended files: `src/jira/sync.ts` and the six test files, plus the pre-existing empty `tirion/logs/164-partial-jira.answer.md` which I did not touch.