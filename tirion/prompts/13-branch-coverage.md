Raise branch coverage of this repository to at least 80%, without changing any behaviour of the source code.

Current totals from npm run test:coverage: lines 91.6%, branches 76.1%. The gate for new code is 80% on every metric.

Steps:
1. Run npm run test:coverage. Read the coverage report and list the source files with the lowest branch coverage, starting with src/night.ts, src/agents/gate.ts, src/agents/triage.ts, src/nurse/*.ts and src/agents/verifier.ts.
2. For each of those files, add unit tests in the matching test/ file that exercise the uncovered branches: error paths, missing config, empty input, timeouts and retries. Use mocks and fakes only. Do not call the network, GitHub, SonarQube or NVIDIA in tests. Do not run real git push or real commands in tests except through the injected runner the code already provides.
3. Do not change src/ logic to make coverage easier. If a branch is truly unreachable, say which one and why in your reply, and leave it uncovered. Do not add exclusions, ignore comments or coverage pragmas anywhere.
4. Keep every existing test passing. Do not delete or weaken an existing assertion.

Rules:
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.
- Keep tests deterministic: no real timers longer than 50 ms, no reliance on the clock or the current date.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass with at least 80% branch coverage overall. Your final reply should be short: the files you added tests to, the test count, and the final lines, branches and functions percentages.
