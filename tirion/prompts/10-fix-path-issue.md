Fix the last open SonarQube issue on this repository. One issue is open: rule typescript:S4036, LOW security, in src/agents/surgeon.ts, around line 214, "Make sure the PATH variable only contains fixed, unwriteable directories."

The cause is the function fixedCommandPath() near the end of src/agents/surgeon.ts. It starts from the fixed list /usr/local/bin, /usr/bin and /bin, and then appends the directory of process.execPath when that directory is not in the list. That appended entry is not fixed, so Sonar flags it.

Make this change: fixedCommandPath() returns only the fixed directories /usr/local/bin:/usr/bin:/bin. Remove the process.execPath branch and the path import if nothing else uses it. Git is installed in /usr/bin on the runner, so git still resolves.

Update test/agents/surgeon.test.ts only where a test expects the execPath directory to be appended. Make that test assert the fixed list instead. Do not delete the test; change what it expects.

Rules:
- Do not add // NOSONAR, eslint-disable or any suppression. Do not exclude any file or rule.
- Do not change any other behaviour, and do not touch the env allowlist in buildTirionEnv.
- Keep every test passing and keep coverage of src/agents/surgeon.ts at 80% or more.
- Do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: the change, the test count, and the coverage number for surgeon.ts.
