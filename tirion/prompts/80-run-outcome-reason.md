Fix readRunOutcomeReason in src/agents/surgeon.ts from prompt 79. Real Tirion jsonl lines put the reason under data.outcome, like this:

{"type":"run_outcome","data":{"outcome":{"status":"incomplete","reason":"recovery_exhausted"}},"ts_unix_ms":1797561840081}

Read the reason from parsed.data.outcome.reason (a string), keep the last run_outcome line, and return null when it is missing. Use no `any`. Update the jsonl fixtures in test/agents/surgeon.test.ts to this real shape and add one test with a run_outcome line that has no reason (expects null). Touch only src/agents/surgeon.ts and test/agents/surgeon.test.ts.

Run test/agents/surgeon.test.ts first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
