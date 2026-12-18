src/agents/triage-agent.ts has the lowest coverage left in Lazarus (about 83% of lines, 67% of branches). Raise it with tests only. Touch only test/agents/triage-agent.test.ts. Do not change any file under src/. Do not skip, disable or loosen any existing test. No network: drive diagnoseWithAgent through the injected runAgent option the suite already uses, returning fake Omega run outputs.

Read triage-agent.ts first and match the real names. Add small tests, each named after the behaviour it checks:

1. Reply content shapes: content as a plain string, as an array of text parts (including parts with no text, which are ignored), and as undefined (falls back with an invalid JSON reason).
2. JSON extraction: a reply wrapped in a ```json fence parses; a reply with prose before and after one {...} object parses; a fence that never closes still parses its contents; a fence with no newline after it falls back; plain prose with no braces falls back.
3. validateDiagnosis failures, each giving a fallback whose reason names the problem: not an object (an array, null, a number), empty or missing summary, summary over 400 characters, risks not an array, more than 5 risks, a risk that is not a string, a risk over 160 characters, focus not an array, a focus entry that is not a string, a focus entry that is not a known concern. Also cover the remaining checks in validateDiagnosis that come after focus.
4. Runner failures: runAgent rejects with a generic error (fallback reason starts "omega runner failed"), and the runner factory throwing "NVIDIA_API_KEY is not set" gives the no-key deterministic fallback. If the factory cannot be injected without touching src, cover only what the existing options allow.
5. deterministicDiagnosis edge cases not yet covered: empty vitals, missing Sonar metrics, and an audit with only high (no critical) findings.

Run test/agents/triage-agent.test.ts first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass with no skipped tests, and triage-agent.ts line and branch coverage must go up.
