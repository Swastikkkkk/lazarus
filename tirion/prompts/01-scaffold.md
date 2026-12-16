Build the scaffold of Lazarus in this repository. Read README.md, docs/PLAN.md and tirion/README.md first. Lazarus is a night crew of AI agents that revives an abandoned npm library. Only the scaffold is in scope now: no agents yet.

Do these things, in this order:

1. Check the Omega packages exist on npm: run `npm view @future-agi/omega-core version`, `npm view @future-agi/omega-sdk version` and `npm view @future-agi/omega-memory version`. Use only the @future-agi scope. Never use any @omega package. Add the packages that exist as dependencies. If one does not exist, say so in your final reply and do not invent a replacement.

2. Create a TypeScript project at the repo root: package.json (name "lazarus", license "Apache-2.0", "type": "module", engines node >= 22), tsconfig.json (strict, NodeNext, outDir dist), and a test runner with coverage (vitest with the v8 provider, reporters "text" and "lcov", output in coverage/). Scripts: build, test, test:coverage.

3. Create src/config.ts. It reads TARGET_REPO_URL and TARGET_BRANCH from environment variables and validates them. It must never hardcode any repo URL. Throw a clear error if TARGET_REPO_URL is missing.

4. Create src/state/checkpoint-store.ts. It stores one record per step: job id, step name, status (pending, running, done, failed), commit sha (optional) and timestamp. The store writes runs/state/night.json with write-then-rename after every save, and it reloads that file on start. It exposes: markStep, isDone, lastUnfinished, and load/save. Corrupt or missing state files must not crash it: start empty and report that.

5. Create src/log/jsonl-logger.ts. Each event is one JSON line with ts, agent, event, job (optional) and detail. The logger writes runs/<run-start>.jsonl and a readable runs/<run-start>.log in parallel, where <run-start> is a UTC timestamp fixed when the run starts, like 2026-12-19T21-04-11Z. Create the runs directory if it is missing.

6. Add unit tests in test/ for config, checkpoint-store and jsonl-logger. Unit tests may mock the filesystem. Aim for at least 80% line coverage on src/. Run the tests and the coverage yourself and fix failures until they pass.

7. Create sonar-project.properties with projectKey Swastikkkkk_lazarus, organization swastikkkkk, sources src, tests test, and sonar.javascript.lcov.reportPaths coverage/lcov.info.

8. Create .github/workflows/ci.yml. On push and pull_request to main it runs: checkout with fetch-depth 0, setup-node 22, npm ci, npm run test:coverage, then the SonarSource sonarqube-scan action using secrets.SONAR_TOKEN. Do not touch the existing tirion.yml workflow.

9. Keep the .gitignore as it is, except add a line for workspace/ at the end. Do not add secrets. Keep .env.example unchanged.

Rules: write only the scaffold described above, no agent logic. Do not add any AI attribution to any file. Do not run git commit or git push; the workflow commits your changes. Before you finish, run npm run build, npm test and npm run test:coverage and confirm they pass. Your final reply should be short: what you built, the test and coverage numbers, and any Omega package that did not exist.
