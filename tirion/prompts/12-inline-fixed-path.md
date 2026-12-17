Fix the last open SonarQube issue in this repository. It is rule typescript:S4036, LOW security, in src/agents/surgeon.ts at about line 218: "Make sure the PATH variable only contains fixed, unwriteable directories."

The rule reads the PATH value at the point where it is set. The value comes from a function call, fixedCommandPath(), which Sonar cannot see through, so it still flags the line. In the runGitCommand function, write the PATH value as a string literal in the env object: PATH: "/usr/local/bin:/usr/bin:/bin". Remove the fixedCommandPath() function if nothing else uses it.

Rules:
- Keep the env object explicit as it is now. HOME stays copied from process.env only if set. Do not spread process.env.
- Do not add // NOSONAR, eslint-disable or any suppression. Do not exclude any file or rule.
- Keep every existing test passing. If a test calls fixedCommandPath() directly, change that test to assert the literal string instead, and say so in your reply.
- Keep coverage of src/agents/surgeon.ts at 80% or more.
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the change, whether any test changed, the test count and the coverage for surgeon.ts.
