Decisive evidence gathered. The lint conjunction **cannot pass**, and not because of anything I can fix within the task:

- **`tests/test-tunnel.js`** — an existing file the job forbids me to change — fails `standard` **on its own**: exit 1, 28 `no-var` warnings, 0 non-warning issues. This failure predates my turn.
- **Whole-repo `standard`** already fails before my change: exit 1 with **1778** issues. The entire codebase uses `var` style that `standard` 17 flags.
- **My new file** adds only the same warning class as every sibling test: 21 `no-var` + 2 `no-deprecated-api`, **0 lines flagged as errors**.

So the check `standard <my-file> && standard <test-tunnel.js>` is a conjunction whose second operand fails on a file I must not touch. No edit to my file can make it pass, and the recovery instruction is explicit: don't change unrelated/pre-existing-failing code to force a check green. Converting my file to `let`/`const` would also violate the job's "in the style of the tests there" (they all use `var`) and still wouldn't clear the conjunction or the 1776 other repo-wide warnings. I left it consistent with the repo.

## What I did for the task
- Added **one new file**, `tests/test-tunnel-proxy-headers.js` (tape, local servers only, matches existing test style). No library code, no existing tests touched. Nothing committed — the job says the Surgeon commits; work is left on `lazarus/job-J14` for the Verifier (`git status` shows exactly that 1 untracked path, as expected).
- Corrected the line mapping: tunnel.js **line 42 is `proxyHost += '443'`** (https default-port branch), **line 149** is the `proxyHeaderWhiteList` override in `setup()`.
- Three tests / 10 assertions, all passing: (1) custom `proxyHeaderWhiteList` forwarded + non-whitelisted dropped + `host` carries the port → covers 149; (2) https destination with no port → `host` becomes `localhost:443` → covers 42; (3) end-to-end CONNECT tunnel with custom whitelist → 200 / `dest ok` / header arrives at proxy.

## What the checks show
- **Coverage (the job's done condition):** `nyc` over the new file leaves tunnel.js uncovered lines at `44,125-130,144,152` — **both target lines 42 and 149 are now covered** (only ≥1 was required). ✅
- **New tests:** 10/10 pass. ✅
- **Full suite** via `LAZARUS_PATIENT_TEST_COMMAND="npm run test-cov"`: 1543 tests, **1541 pass**, 2 fail — both the known pre-existing `test-form-data.js` "multipart formData + basic auth" cases (400 vs 200) that predate this job. No other test regressed. ✅
- **Lint:** fails, but **pre-existing and repo-wide** (1778 issues; the untouched `test-tunnel.js` alone fails with 28 warnings). My file contributes only the same `var`-style warnings as all sibling tests, 0 errors. I did not alter unrelated code or the forbidden existing test to force this green.

No library bug found. Line 44 (`proxyHost += '80'`, http no-port branch) stays uncovered but was out of scope.

No further changes are warranted, and I'm leaving the work as-is. Here is the final state:

## Why the flagged check fails — and why it cannot pass from this task
The check is a conjunction of three `standard` runs, and **all three failure sources are outside what this job authorizes me to change**:

1. `standard tests/test-tunnel.js` — fails **on its own, pre-existing**: 28 `no-var` warnings, 0 errors. The job explicitly forbids changing existing tests.
2. `standard tests/test-tunnel-proxy-headers.js` — my new file: 21 `no-var` + 2 `no-deprecated-api` **warnings, 0 errors**. These are the exact same warning classes every sibling test file produces; the job explicitly requires "the style of the tests there", which is uniformly `var`-based.
3. `standard` (whole repo) — fails **pre-existing**: ~1778 issues across the codebase before my file existed.

So even a perfectly lint-clean version of my file leaves operands 1 and 3 failing. Per the recovery rule ("do not change unrelated code to make the check pass"), I did not convert files to `let`/`const` or touch existing tests. This repo's lint baseline is broken repo-wide (standard 17 vs. a `var`-era codebase); only the user/Surgeon can unblock that, e.g. by accepting the pre-existing baseline or scheduling a separate style-modernization job.

## Task deliverables (all verified earlier, nothing changed since)
- **One new file** `tests/test-tunnel-proxy-headers.js`; no library or existing-test changes; nothing committed (Surgeon commits) — `git status` shows exactly the 1 expected untracked path.
- **Both target lines covered**: line 42 is `proxyHost += '443'` (https default-port branch) and line 149 is the `proxyHeaderWhiteList` override; `nyc` over the new file shows tunnel.js uncovered lines are now `44,125-130,144,152` — 42 and 149 are both hit (done condition required ≥1).
- **New tests**: 3 tape tests, 10 assertions, 10/10 pass (local servers only): custom-whitelist forwarding + dropped non-whitelisted headers, https-no-port → `localhost:443` proxy host, and an end-to-end CONNECT tunnel returning 200/`dest ok` with the custom header arriving at the proxy.
- **Full suite** (`LAZARUS_PATIENT_TEST_COMMAND="npm run test-cov"`): 1541/1543 pass; the only 2 failures are the known pre-existing `test-form-data.js` basic-auth/multipart cases. No regressions.
- No library bug found; line 44 (`'80'` branch) remains uncovered but was out of scope.