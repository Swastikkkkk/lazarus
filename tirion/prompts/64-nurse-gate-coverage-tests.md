Raise coverage of src/nurse/nurse-agent.ts (about 88% of lines) and src/agents/gate.ts (about 92%) with tests only. Touch only test/nurse/nurse-agent.test.ts and test/agents/gate.test.ts. Do not change any file under src/. Do not skip, disable or loosen any existing test. No network and no real scanner: use the injected runner, fetch, clock and sleep options the suites already use.

Read both source files first and match the real names. Add small tests, each named after the behaviour it checks.

nurse-agent.ts, through runNurseAgent with a fake Omega runner:
1. Reply content as a plain string, as an array of text parts (parts without text are ignored), and as undefined (fallback note).
2. JSON extraction: a ```json fenced reply parses, a fence that never closes still parses, a fence with no newline after it falls back, prose around one {...} object parses, prose with no braces falls back, and a fenced body that is not valid JSON falls back with "model output was not valid JSON".
3. validateNurseNote failures, each giving the fallback note: not an object (array, null), headline missing or over 140 characters, notes not an array or more than 5, a note over 200 characters or not a string, nextNight not an array or more than 3, a nextNight item over 160 characters or not a string, and any checks after nextNight (such as unknown job ids).
4. No NVIDIA_API_KEY gives the fallback with reason "NVIDIA_API_KEY is not set"; a runner factory that throws gives "omega runner unavailable: ...", if the existing options allow injecting it without touching src.

gate.ts, through pollQualityGate with a fake fetch, clock and sleep:
5. A 4xx response other than 429 returns ERROR_HTTP at once, with the first error message from the JSON body appended when present, and without it when the body has no errors or is not JSON.
6. A 429 or 5xx response retries until timeout and ends ERROR_HTTP with the last error.
7. PENDING then SUCCESS returns SUCCESS with the analysis id; FAILED and CANCELED return as is; an unknown status returns ERROR_HTTP "CE task returned unexpected status: X"; a fetch that throws is retried.
8. runScannerCommand: a missing executable resolves with a null or non-zero exit code instead of throwing.

Run the two test files first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass with no skipped tests, and both files' line coverage must go up.
