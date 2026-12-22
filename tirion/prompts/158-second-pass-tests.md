Tests only, in test/night.test.ts; change src/night.ts only if one of them shows a real bug, and say so. Coverage of src/night.ts dropped after prompts 145 and 154. Add tests for:

1. job.partial is logged right after a partly fixed merge, and not after a full one.
2. The second pass inside a fix round: a job rejected at verification gets attempt 3; one with no time left logs night.time_left.
3. A crash and resume in the middle of attempt 3 continues attempt 3 and never makes an attempt 4.
4. With the real CheckpointStore, attempt 3 calls the surgeon step again with attempt 3 and the earlier failure reasons in the prompt.
5. Every other line of src/night.ts that "npm run test:coverage" lists as uncovered and that a test can reach through runNight with fakes.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
