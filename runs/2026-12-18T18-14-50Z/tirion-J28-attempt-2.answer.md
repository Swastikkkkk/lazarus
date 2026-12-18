Done. Job J28 is complete and the work is left uncommitted on `lazarus/job-J28` for the Verifier.

## What was wrong
The prior attempt bumped `mime-types` to the latest (`^3.0.2`) but left 2 tests failing. Root cause: mime-types v3 changed the `.js` mapping from `application/javascript` → `text/javascript`. `request.js:500` sets a piped read-stream's content-type via `mime.lookup(src.path)`, so the server now receives `text/javascript`, while `tests/test-pipes.js` still hardcoded the old value.

## Fix
One-line change in `tests/test-pipes.js:217` (the shared `testPipeFromFile` helper, which backs both failing tests):
- `t.equal(req.headers['content-type'], 'application/javascript')` → `'text/javascript'`

This is the legitimate "dependency changed the behavior" case — the library code is correct as-is; only the outdated test expectation needed updating. No source files touched.

## Verification
- **Done condition:** `npm outdated` no longer lists `mime-types` ✅
- **Version:** installed mime-types is `3.0.2` (latest) ✅
- **Covering test:** `node tests/test-pipes.js` → 36/36 pass ✅ (ran only this file; full suite left to the Verifier)
- **npm audit (once):** no mime-types advisory; the 42 reported vulnerabilities are pre-existing in the deprecated `request` dependency tree, unrelated to this change.

## State / assumptions
- Tracked change: only `tests/test-pipes.js` (+1/−1). `package.json` (`^3.0.2`) was already committed in the prior attempt; I did not commit.
- `LAZARUS_PATIENT_INSTALL_COMMAND` was not set, so I used `npm install` (1 install this retry; 2 total, within the cap). It synced 4 stale packages.
- `package-lock.json` is gitignored in this repo, so it's consistent on disk but untracked — nothing to commit there.