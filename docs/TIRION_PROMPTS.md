# Tirion prompts

All code in this repo is written by Tirion. Each prompt below is pasted into Tirion, run from the repo root, one at a time, in order. After each one: run the tests, commit, push to main.

## Prompt 1: scaffold, state store, log

```text
You are building "Lazarus" in this repo: a crew of AI agents, run on the Omega framework, that revives an abandoned but still-used open-source repo overnight. Read README.md and docs/PLAN.md first; they describe the whole design. In this step build only the foundation below, nothing else.

1. Project setup
- Node 22.18+, TypeScript (strict), ESM ("type": "module"). Source in src/, tests in test/.
- Install from npm: @future-agi/omega-core, @future-agi/omega-sdk, @future-agi/omega-memory. Never install anything from the @omega scope (Omega's own docs import "@omega/core"; in our code that package is "@future-agi/omega-core").
- Dev deps: typescript, vitest, @vitest/coverage-v8, eslint with typescript-eslint, tsx.
- Scripts: build (tsc), test (vitest run), coverage (vitest run --coverage with lcov output to coverage/lcov.info), lint.
- Keep .gitignore, LICENSE and README.md as they are.

2. src/state/nightState.ts: the crash-safe night state
- Types: Job { id, kind: "build" | "security" | "dependency" | "test" | "code-smell" | "bug", title, status: "queued" | "in_progress" | "merged" | "rejected" | "needs_human", attempts, branch?, tirionSessionId?, gate?: "passed" | "failed", commit?, startedAt?, finishedAt? } and NightState { nightId, patient, startedAt, restarts, vitalsBefore?, vitalsAfter?, jobs: Job[] }.
- Functions: loadState(path), saveState(path, state) that writes to a temp file in the same folder, fsyncs it and renames it over the real file (so a kill mid-write never leaves a broken file), nextJob(state) (first in_progress job, else first queued), updateJob(state, id, patch) returning a new state.
- On load, any job left "in_progress" stays in_progress so the runner resumes it, and restarts is incremented.

3. src/log/nightLog.ts: the timestamped run log
- appendEvent(dir, { agent, event, job?, detail? }) appends one JSON line with an ISO timestamp to runs/<YYYY-MM-DD>/log.jsonl, creating the folder if needed, and flushes before returning.
- readEvents(file) returns the parsed lines and skips a truncated last line instead of throwing.

4. Tests in test/ for both modules, including: a write interrupted before rename leaves the old state readable; resume picks the in_progress job before queued ones; a truncated log line is skipped. Aim for 90%+ line coverage on these files.

5. CI: .github/workflows/ci.yml on push to main and on pull requests: checkout with fetch-depth 0, setup Node 22, npm ci, lint, coverage, then the SonarQube Cloud scan with SonarSource/sonarqube-scan-action using secrets.SONAR_TOKEN. Add sonar-project.properties with sonar.organization=REPLACE_ORG, sonar.projectKey=REPLACE_KEY, sonar.sources=src, sonar.tests=test, sonar.javascript.lcov.reportPaths=coverage/lcov.info.

Don't commit anything and don't create a .env. When done, run npm run lint and npm run coverage and show me the results.
```
