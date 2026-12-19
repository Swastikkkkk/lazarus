Two small changes. Touch only src/agents/planner.ts, src/agents/surgeon.ts and their tests.

1. Dependency jobs reformat code. In the 6-hour run, J05 and J32 (standard 17.1.2) reformatted 74 files to satisfy the new linter, which blew the diff budget, although the night's test command does not run lint. Add this sentence to both the security and the deps entries of CONCERN_GUIDANCE in planner.ts: "Do not reformat or edit source or test files to satisfy a newer linter or formatter; the night's test command does not run lint. Change only the dependency unless a test fails because of the new version." Test that a deps job's and a security job's Surgeon prompt contain it.
2. In surgeon.ts raise DEFAULT_SURGEON_FIRST_ANSWER_SECONDS from 240 to 420 (large prompts on the free endpoint can take more than 4 minutes to start answering; in the run three models in a row were dropped at 242 s). Keep the env override. Update the tests that assume 240.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
