Some failing tests of the patient pass when their file runs alone and fail only in the full run, because an earlier test file leaves shared state behind. The Surgeon is told never to run the whole suite, so it lost 15 minutes finding that out, although the whole suite takes 5 seconds. Change src/agents/triage.ts, src/agents/planner.ts and their tests only. Start writing code right away; this is a small change.

1. triage.ts: the tests result gets an optional durationSeconds, the wall time of the test command, rounded up, measured with the injected clock.
2. planner.ts: for tests jobs with a known file, when durationSeconds is 60 or less, replace the line "Do not run the patient's whole test suite; ..." with: "The whole suite takes about 5 seconds: run it with LAZARUS_PATIENT_TEST_COMMAND to reproduce the failure first, and once more at the end to check that nothing else broke. Send its output to a file and read only the lines with 'not ok'." With a longer or unknown duration the old line stays.
3. Every tests job with a known file also gets: "If the file passes when it runs alone, an earlier test file in the same process leaves shared state behind (a pool, a global agent, a changed default). Find it by running that file together with the earlier ones, then fix the leak: in the library when the library shares state wrongly, else in the test file that leaves it behind." and "Read at most a few files before the first edit. Make the smallest edit that could work early, run the check, then refine."
4. The line "npm test also runs lint, ... run only the test file named above" becomes "npm test also runs lint, which fails for older reasons. Do not fix lint."
5. Coverage jobs get the whole-suite line too when the suite is that fast.

Tests: short, long and unknown durations, and the exact lines for both kinds of job.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
