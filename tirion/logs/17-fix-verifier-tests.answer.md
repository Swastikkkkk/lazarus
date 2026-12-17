All green. One line added per test: `gitRunner: fakeGitRunner()` in its `verifyJob` call — every failure had the same cause: the prompt-14 policy check runs `git diff`/`git log` in the worktree before the build step, these 8 tests predate it and supplied no `gitRunner`, so the real `runGitCommand` failed in the non-git fixture worktree and `verifyJob` returned its early "git diff failed" failure. The source was correct in every case (including test 3: `chooseBuildScript` already falls back to `npm run test` when there is no build script); no test expectation was wrong, so nothing but mocks changed. Only `test/agents/verifier.test.ts` was modified (+8 lines).

Per test — all **mock**:
1. does not resume when checkpoint status is running — mock
2. does not resume when checkpoint detail is not a VerificationResult — mock
3. handles no build script (`chosen.name === null`) — mock (source fallback already correct; expectation unchanged)
4. handles test runner throwing an exception — mock
5. handles coverage report missing — mock
6. handles test exit code non-zero — mock
7. logs job.rejected when verification fails — mock
8. handles attempt parameter for checkpoint step — mock

The other 4 tests from the prompt's list (SonarQube fetchImpl error, missing sonar config, npm audit throw, npm outdated throw) already passed on current main — no action needed. No policy rule was changed; no test was deleted, skipped, or weakened.

**Final counts:** `npm run build` exit 0; `npm test` **322 passed / 0 failed** (15 files); `npm run test:coverage` exit 0.

**Coverage:**
- `src/agents/verifier.ts`: 90% stmts, 80.14% branch, 94.73% funcs, 90.38% lines
- `src/policy/codegen-policy.ts`: 100% across statements, branch, functions, lines