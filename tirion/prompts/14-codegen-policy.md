Add a codegen policy check that inspects every change Tirion makes on a job branch, and wire it into the night crew before the Verifier runs. The full design is in docs/UPGRADE.md, section 1. Read it first.

Create src/policy/codegen-policy.ts. It exports a pure function checkCodegenPolicy(input) where input has: the changed files with their status (added, modified, deleted), the unified diff text, the commit message, and the test counts before and after. It returns an object with one entry per rule: { rule, ok, detail }. Never throw for a rule failure; return ok false with a detail that names the file and line.

Rules, all required:
1. allowed-paths: only paths under src/, test/, and the files package.json, tsconfig.json, vitest.config.ts. Anything else (.github/, tirion/, docs/, .gitignore, workspace/, runs/) fails.
2. no-suppression: an added line in the diff containing NOSONAR, eslint-disable, @ts-ignore, @ts-expect-error, istanbul ignore, v8 ignore, or @coverage fails.
3. no-exclusion: an added line in tsconfig.json, vitest.config.ts or sonar-project.properties that adds an exclude, exclusions, or coverage.exclude entry fails.
4. no-skipped-tests: an added line containing it.skip, describe.skip, test.skip, .only, xit(, or xdescribe( fails. A test count after the change lower than before fails.
5. no-secrets: an added line containing nvapi-, ghp_, github_pat_, AKIA, or -----BEGIN fails.
6. no-attribution: the commit message containing Co-Authored-By, Generated with, or Claude fails.
7. diff-budget: more than 400 changed lines in total fails.

Wire it in:
- In src/agents/verifier.ts, run checkCodegenPolicy before the build. If any rule fails, the verifier result is failed, the rule results are recorded in the checkpoint under the step name "policy", and the Surgeon gets one retry with the failed rule details in its prompt.
- In src/night.ts, the retry path already exists for failed jobs. Pass the policy detail into that retry prompt. Use the existing retry mechanism; do not add a second one.
- The job result written to the JSONL log must include the policy outcome for each rule.

Tests: add test/policy/codegen-policy.test.ts with one passing case and one failing case per rule, using fixed strings for the diff and the commit message. Add a test that verifier.ts stops before build when the policy fails. Use mocks for the runner, the git calls and the checkpoint store. No network, no real git.

Rules:
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.
- Do not add any suppression or exclusion to make your own code pass.
- Keep every existing test passing. Do not weaken an assertion.
- Keep branch coverage of the new file at 90% or more.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the files you added and changed, the test count, and the coverage of codegen-policy.ts.
