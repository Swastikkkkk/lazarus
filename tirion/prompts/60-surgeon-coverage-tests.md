src/agents/surgeon.ts is the least covered file in Lazarus (about 80% of lines). Raise its coverage with tests only. Touch only test/agents/surgeon.test.ts. Do not change any file under src/. Do not skip, disable or loosen any existing test. Use mocks and temp directories only: no network, no real Tirion, no real git remote.

Add focused tests for these paths, reading surgeon.ts first to match the real names and signatures:

1. looksLikeInputPrompt: true for "Press any key to continue", "press  ENTER   to continue" (several spaces), and "PRESS return to Continue"; false for "press to continue" with nothing in between when only one space separates the words, for "press X" followed by a newline before "to continue", for a middle part longer than 60 characters, and for an empty string.
2. tirionFailure messages as seen through runSurgeon results: a Tirion step that timed out gives "Tirion timed out", one that prompted for input gives "Tirion requested interactive input", a non-zero exit gives "Tirion exited with code N". Drive these through the injected command runner the suite already uses.
3. runSurgeon when the Tirion step throws (the injected runner rejects): the result is failed, the answer and jsonl files exist afterwards, and a tirion.finished event is logged.
4. runSurgeon resuming from checkpoints: when the commit step is already marked done with a stored detail, that detail is returned as is; when it is done without detail, the result is "committed" with the stored sha, or "no_change" when no sha was stored.
5. Session reuse: when the session store already holds a successful session for the same job, attempt and run id, Tirion is not run again, the stored answer path is used, and the step reports reused. Use the in-memory or temp-file store the suite already uses, or a small fake that satisfies the store interface.
6. gitCommandEnv and readSurgeonTimeoutMinutes edge cases that are not yet covered (invalid, zero or negative minutes fall back to the default).

Keep each test small and named after the behaviour it checks. Run test/agents/surgeon.test.ts first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass with no skipped tests, and surgeon.ts line coverage must go up.
