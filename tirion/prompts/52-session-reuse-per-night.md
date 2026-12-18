Bug found in night 3: the Surgeon reused Tirion sessions saved by earlier nights. reusableSuccessfulSession in src/agents/surgeon.ts (around line 747) matches only lazarusJobId and lazarusAttempt, and the session store file survives between nights on the self-hosted runner. So a new night's J01 got an old J01 result in 0 seconds, Tirion never ran, and the job was marked no_change and sent to a human. Fix it. Touch only src/agents/surgeon.ts, src/night.ts, test/agents/surgeon.test.ts and test/night.test.ts. Under 120 lines.

1. In executeTirion, add `lazarusRunId: options.workflowRunId` to the session metadata when workflowRunId is set.
2. reusableSuccessfulSession takes the runId too and only returns a session whose metadata.lazarusRunId equals it. With no runId, it never reuses anything.
3. In src/night.ts (line ~169), the default runId becomes `process.env.LAZARUS_RUN_ID` (trimmed) when it is set and not empty, else the current `night-<date>` value. An explicit options.runId still wins.

Tests with fakes only:
- surgeon: a store holding a succeeded session for J01 attempt 1 with lazarusRunId "night-a"; running J01 attempt 1 with workflowRunId "night-b" runs the command runner (no reuse); with "night-a" it reuses and does not call the runner.
- surgeon: a succeeded session with no lazarusRunId is not reused.
- night: with env LAZARUS_RUN_ID "night-42" and no options.runId, the night.started event detail has runId "night-42".

Run the two test files first, then the whole suite. Everything must pass, no skipped tests.
