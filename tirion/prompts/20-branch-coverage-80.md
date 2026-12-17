Raise branch coverage to at least 80% across the repository, without changing source behaviour.

Current: branches 77.6%, lines 92.6%.

1. Run npm run test:coverage and list the source files with the lowest branch coverage. Start with src/night.ts, src/agents/gate.ts, src/agents/triage.ts, src/nurse/*.ts and src/policy/codegen-policy.ts.
2. Add tests in the matching test/ files for the uncovered branches: error paths, missing config, empty input, timeouts, retries. Mocks and fakes only.
3. If a branch cannot be reached, say which one and why in your reply. Do not add exclusions or ignore comments.
