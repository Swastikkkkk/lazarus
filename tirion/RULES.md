Standing rules for every Tirion run on this repository. They apply to the task below, whatever it says.

Scope
- Only change files under src/, test/, video/, package.json, tsconfig.json and vitest.config.ts.
- video/ is the handover video's own Remotion project with its own package.json. Work there only when the task says so, and check it with its own commands from inside video/.
- Never change .github/, tirion/, docs/, .gitignore, workspace/ or runs/.
- Do not run git commit or git push. The workflow commits.

No shortcuts
- Do not add NOSONAR, eslint-disable, @ts-ignore, @ts-expect-error, istanbul ignore, v8 ignore or @coverage.
- Do not add exclusions to tsconfig.json, vitest.config.ts or sonar-project.properties.
- Do not skip, only or delete a test. Do not weaken an assertion.
- Unit tests use mocks and fakes only. No network, no real GitHub, SonarQube or NVIDIA calls, no real git push.

Secrets and attribution
- Never write an API key or token into any file. Never add AI attribution anywhere (no Co-Authored-By, no "Generated with", no "Claude").

Finish
- Run npm run build, npm test and npm run test:coverage, and make them pass before you finish.
- Keep the final reply short: what changed, the test count, and the coverage of the files you touched.
