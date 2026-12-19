Raise test coverage, tests only. Repo line coverage is 94.9% and must reach 96%. This prompt covers two files; another prompt covers triage.ts, flaky-tests.ts and discord.ts at the same time, so do not touch their tests.

Files and their current line coverage: src/night.ts 91.6% and src/agents/surgeon.ts 93.6%. Bring each to at least 96% lines by adding tests for the lines the coverage report lists as missed: the second pass (time running out, a job that merges, one that fails again, verification failures not retried), resume of a saved night, time-left checks, the Surgeon's model fallback, silence and first-answer timeouts, a Tirion exit that is not 0, and missing environment variables. Change only test/night.test.ts and test/agents/surgeon.test.ts. Do not change anything under src/ unless a test exposes a real bug; then fix only that bug and name it in your summary.

Mocks only: no network, no real Tirion, npm or git. Each test asserts behaviour (state saved, events logged, calls made), not just that a line ran. No skipped tests.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass.
