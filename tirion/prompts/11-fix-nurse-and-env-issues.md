Fix the nine SonarQube issues that are open on new code in this repository, and fix them in the code only. They are, file by file:

1. src/nurse/morning.ts line 106, rule S2871, HIGH reliability: a sort without a compare function that uses String.localeCompare. Pass a compare function that calls localeCompare.

2. src/nurse/proof.ts, rule S8786, MEDIUM reliability, at lines 19, 23, 27, 31, 60, 85 and 86: regular expressions with super-linear backtracking. Rewrite each one so it runs in linear time, with no nested or overlapping quantifiers and no ambiguous alternation. Keep exactly the same matches for the inputs the tests use. If a line builds a regex from a string, you may replace the regex with a plain string or character check when that is simpler.

3. src/agents/surgeon.ts line 214, rule S4036, LOW security: the runGitCommand function spreads all of process.env into the env object for execFile and then overrides PATH. Build the env object explicitly instead: PATH set to the fixed value from fixedCommandPath(), and HOME copied from process.env only if it is set. Do not spread process.env. Keep the same behaviour for git.

Rules:
- Do not add // NOSONAR, eslint-disable, @ts-ignore or any other suppression. Fix the code.
- Do not exclude any file or rule from tsconfig, vitest, coverage or any Sonar setting. Do not change gate settings.
- Do not add new dependencies.
- Keep every existing test passing. Do not delete or weaken a test. If a test asserts the old regex's internal behaviour rather than its results, change the assertion to the result, and say so in your reply.
- Keep coverage of src/nurse/ and src/agents/surgeon.ts at 80% or more.
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: which of the nine items you fixed, the test count, the coverage numbers for src/nurse and surgeon.ts, and any test assertion you changed and why.
