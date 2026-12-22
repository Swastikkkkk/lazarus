All done — the file is consistent and verified. No commit was requested (the Surgeon commits), so the single untracked path `tests/test-getProxyFromURI.js` stays for the Verifier.

## What I did for the task

- **Added `tests/test-getProxyFromURI.js`** (only change; no library code or existing tests touched): 3 tape tests / 6 assertions exercising line 76 of `lib/getProxyFromURI.js` — the fallback `return null` for protocols that are neither `http:` nor `https:`:
  1. `getProxyFromURI({protocol: 'ftp:', ...})` returns `null` (proxy env vars cleared, so the `null` can only come from line 76).
  2. Same result even with `HTTP_PROXY`/`HTTPS_PROXY` set — proves the env branches are skipped and line 76 returns.
  3. End-to-end: `request({uri: 'ftp://localhost:21'})` runs `getProxyFromURI` in `init` and emits `Invalid protocol: ftp:` — asserted on the error; no network used.
- **Lint fix this turn:** made my new file pass `standard` (object-curly-spacing + trailing newline). It now exits 0; the remaining `no-var` notices are warnings only, matching the style of every existing file in the repo.

## What the checks show

- **Coverage (the done condition):** `nyc` on the new file lists uncovered lines `5-36,50,56,62,67` — **line 76 is now covered**.
- **New tests:** 6/6 pass, exit 0.
- **Full suite** (`LAZARUS_PATIENT_TEST_COMMAND="npm run test-cov"`, output to file, read only `not ok` lines): 1520 tests, 1514 pass, **6 fail — identical set to the pre-change baseline** (failures are the same tests, renumbered +6 because my 6 new tests precede them; 318/319 unchanged). No new failures.

## What still fails, and why (outside this job's scope)

- **Repo-wide `standard`/`npm run lint`** still fails on pre-existing files — including `lib/getProxyFromURI.js` itself (`object-curly-spacing` at line 16) plus `no-var` warnings throughout — under standard 17.1.2. I verified this on untouched files before making any change; the job forbids modifying library code or existing tests, and lint is not part of `LAZARUS_PATIENT_TEST_COMMAND`, so I left it as-is.
- **6 pre-existing test failures** (multipart+basic-auth and proxy-tunnel areas) were present on the baseline run before my change and are untouched by it.

No real bug found in the library.