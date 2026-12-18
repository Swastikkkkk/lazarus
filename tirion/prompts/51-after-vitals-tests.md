Prompts 48 and 50 changed code with no tests for it. Add the tests only. Touch only test/night.test.ts, test/nurse/report.test.ts and test/nurse/nurse-agent.test.ts. Do not change anything under src. Under 150 lines.

1. test/night.test.ts, new describe "after vitals". Reuse execute(), fakeSteps(), plan(), events(). steps.triage is already a vi.fn returning vitals().
   - plan(1), all fakes pass: steps.triage is called twice; the second call's options have checkpoints undefined (steps.triage.mock.calls[1][0].checkpoints); events include a triage.vitals whose detail.phase is "after".
   - plan(3) with the night's job limit set to 1 (find how the existing tests set NIGHT_MAX_JOBS and do the same): reason is NIGHT_MAX_JOBS and steps.triage is still called twice.
   - steps.verifier fails every time so nothing merges: steps.triage is called once.
   - plan(1), steps.triage resolves vitals() on the first call and rejects with new Error("npm ci failed") on the second: events include night.vitals.after_failed with detail.reason "npm ci failed", and the last event is night.finished.
2. test/nurse/report.test.ts: import toRelativeLink from src/nurse/markdown.ts and test it directly: path.join(process.cwd(), "runs", "x.jsonl") gives "../../runs/x.jsonl"; path.join(os.tmpdir(), "x.jsonl") gives null; "runs/x.jsonl" gives "../../runs/x.jsonl"; an https link and null come back unchanged.
3. test/nurse/nurse-agent.test.ts: call buildFallbackNote with a model where one job has two rejected attempts and then needs_human. Read buildFallbackNote first to see what it takes. The headline counts that job once, as needing a human, and does not count it as rejected.

Run the three test files first, then the whole suite. Everything must pass, no skipped tests.
