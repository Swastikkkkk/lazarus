Fix the SonarQube issues that fail the quality gate on main in this repository. Read src/ first. The gate fails on two conditions: Reliability is D because of one HIGH reliability issue, and Security is B because of one LOW security issue. Eleven new issues are open. Fix all eleven in the code. Do not change behaviour, do not change any test's expectations, and do not weaken the gate.

The eleven issues, file by file:

1. src/night.ts line 446, rule S2871 (HIGH reliability): a sort without a compare function that uses String.localeCompare. Pass a compare function that calls localeCompare, so the sort is reliably alphabetical.

2. src/agents/gate.ts line 467, rule S8786: a regular expression with super-linear backtracking. Rewrite it so it runs in linear time (no nested or overlapping quantifiers). Keep the same matches.

3. src/agents/surgeon.ts line 69, rule S8786: same kind of regex fix.

4. src/agents/surgeon.ts line 152, rule S4036 (LOW security): the PATH environment variable is passed through from the inherited environment. Set PATH to a fixed value that is not inherited: "/usr/local/bin:/usr/bin:/bin", plus the directory of process.execPath if it is not already in that list. Never copy the inherited PATH. Keep the environment allowlist as it is.

5. src/agents/triage.ts lines 286, 287 and 356, rule S8786: three more regex fixes, the same kind as item 2.

6. src/state/checkpoint-store.ts lines 206 and 207, rules S6959 and S7727: the two reduce() calls. Add an explicit initial value to each reduce, and do not pass the named functions earlier and later directly to reduce; wrap them in an arrow function.

Rules:
- Do not add // NOSONAR, eslint-disable, @ts-ignore or any other suppression comment. Fix the code.
- Do not exclude any file or rule from tsconfig, vitest, coverage or any Sonar setting.
- Do not add new dependencies.
- Keep every existing test passing. Add a test only where a fixed function has no test yet, and keep coverage of each changed file at 80% or more.
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: which of the eleven items you fixed, the test count, and anything you could not fix.
