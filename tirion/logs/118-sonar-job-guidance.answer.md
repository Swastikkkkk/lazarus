Done. No commit made — per the standing rules the workflow commits, and no commit was requested.

**What changed**
- `src/agents/planner.ts`: added a private `SONAR_FIX_RULES` constant with the four behaviour-preservation sentences (no behaviour change for any input and no editing expected test values; never change protocol-required hash/cipher/signature algorithms, key sizes or encodings, otherwise write "no safe fix: \<rule\> in \<file\> is required by \<protocol\>"; sort comparators must keep UTF-16 code-unit order, no `localeCompare`; no `eslint-disable`/`NOSONAR`/suppression comments). `CONCERN_GUIDANCE.smells` and `.bugs` now carry those rules joined as one guidance string; per-file SonarQube jobs append the same four lines to their prompt note after the issue lines. Security, deps, build and tests guidance is untouched.
- `test/agents/planner.test.ts`: mirrored the rules as a local fixture and added two tests — one asserting every smells and bugs job prompt contains all four rules while security/deps prompts contain none and keep the existing install-cap guidance, one asserting a per-file Sonar job's prompt note carries the rules after the issue lines.

**Checks**
- `npx vitest run test/agents/planner.test.ts` — exit 0 (all tests in the file pass, including the 2 new ones; the EROFS line in the output is only vitest failing to write a GitHub step-summary file, not a test failure).
- `npx tsc --noEmit` — clean.

**Not done within the time limit**
- The full suite with `npm run test:coverage` was not run (the run's time limit arrived first), so no total test count or coverage figures for the touched files can be quoted. Nothing else is known to fail; the workflow's own CI run will cover the full suite.