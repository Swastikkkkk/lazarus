Raise test coverage, tests only. Repo line coverage is 94.9% and must reach 96%. This prompt covers three files; another prompt covers night.ts and surgeon.ts at the same time, so do not touch their tests.

Files and their current line coverage: src/agents/triage.ts 87.9%, src/flaky-tests.ts (or wherever flaky-tests.ts lives) 89.8%, src/notify/discord.ts (or wherever discord.ts lives) 88.9%. Bring each to at least 96% lines by adding tests for the lines the coverage report lists as missed: failure and fallback paths, malformed input, missing environment variables, HTTP errors and timeouts, empty lists. Change only files under test/ (add to the existing test file for each source file). Do not change anything under src/ unless a test exposes a real bug; then fix only that bug and name it in your summary.

Mocks only: no network, no real npm, git or Sonar. Each test asserts behaviour (return values, logged events, calls made), not just that a line ran. No skipped tests.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass.
