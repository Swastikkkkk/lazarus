All work is finished and the tree is consistent — no edits remain, and no commit is made (the job states the Surgeon commits; `git status` correctly shows the single new untracked path `tests/test-cookies-parse.js`, with zero modified tracked files).

## What I did for the task
- Added **`tests/test-cookies-parse.js`** — the only change in this job:
  1. `request.cookie({ uri: 'foo=bar' })` → exercises **line 10** (`str = str.uri`); asserts parsed `key === 'foo'`, `value === 'bar'`.
  2. `request.cookie(42)` → exercises **line 13**; asserts it throws an error matching `/only accepts STRING/`.
- No library code or existing tests were touched.

## What the checks show
- **Done condition met:** baseline `npm run test-cov` (run before my file existed) showed `DA:10,0` / `DA:13,0` in `coverage/lcov.info` for `lib/cookies.js`; the final run shows `DA:10,1` / `DA:13,1`. My tests alone pass 3/3.
- **The quoted chain fails only at stage 2, for a pre-existing reason:**
  - Stage 1, `standard tests/test-cookies-parse.js`: **passes (exit 0)** — confirmed in the last verification run.
  - Stage 2, `npm run test-cov`: **exit 1** because of exactly 2 failures in `tests/test-form-data.js:114/115` (multipart formData + basic-auth POST expects status 200, gets 400). These same 2 failures exist in the baseline run made **before my file existed** (`not ok 318/319`, 1528/1530 pass); the final run has the identical failures renumbered 321/322 (1531/1533 pass), the +3 shift being exactly my 3 new assertions running earlier in file order. Failure count is unchanged: 2 before, 2 after — no test started failing because of this job.
- Per the job's constraints (don't change library code or existing tests) and the recovery guidance (don't change unrelated code to make a pre-existing failure pass), I left `tests/test-form-data.js` and the library untouched.

## What remains / what still fails
- The 2 `test-form-data.js` failures remain — a pre-existing multipart-formData/basic-auth issue unrelated to cookies, suitable for its own job. If the night crew wants that chain green, that failure must be fixed separately.
- Nothing else remains for J13: both target lines are covered with asserted results, and the work is left uncommitted on `lazarus/job-J13` for the Surgeon and Verifier.