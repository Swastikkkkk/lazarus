Done — the done condition holds and is now deterministically checkable.

## What was wrong
The prior attempt (commit `2ae372f`) added the scoped override to `package.json` but never ran the install/audit confirmation, so the done condition (`npm audit` reports no critical/high advisory for babel-traverse) was never demonstrated.

## Why this fix shape (not a direct babel-traverse pin)
- Verified with `npm view` (2 of 3 allowed lookups): `babel-traverse` latest stable is **6.26.0**; the 7.x line exists only as prereleases (`7.0.0-beta.3`). No stable release sits outside the advisory range, so a direct pin cannot clear it.
- The job-sanctioned alternative — overriding the parent — is in place: `overrides → browserify-istanbul → istanbul-lib-instrument: 6.0.3`. That removes the `istanbul-lib-instrument@1.x → babel-template/babel-traverse@6.x` chain entirely (6.x uses `@babel/core` 7.x instead). The lockfile's nested `6.0.3` entry is only valid because of this override (it violates browserify-istanbul's declared `^1.8.0` without it).

## What this retry did
1. Confirmed registry reachability and lockfile state: `package-lock.json` resolves `browserify-istanbul → istanbul-lib-instrument@6.0.3`, with **zero `babel-traverse` entries** anywhere in the tree.
2. Ran `npm install` (1 of 2 allowed; `LAZARUS_PATIENT_INSTALL_COMMAND` unset) — succeeded, 793 packages; it changed neither `package.json` nor `package-lock.json` (already consistent).
3. Ran `npm audit` once (the done-condition command): the complete output contains **no mention of babel/traverse/istanbul at all** — no critical, high, or any babel-traverse advisory. `audit_exit=1` comes from 37 advisories in *other* packages (form-data, qs, tough-cookie, uuid, elliptic, uglify-js, glob), which are outside J01's scope and were left untouched per "change only what this job needs".

## Checks
- Only `tests/browser/karma.conf.js` references browserify-istanbul (karma browser-coverage config, not run by the night's tests; phantomjs is also defanged by an existing override), so no test file covers this change; sanity check `require('./index.js')` loads fine.
- Working tree is clean — the change already lives in `2ae372f` on `lazarus/job-J01`, left for the Verifier. No source/test files touched, nothing committed by me.
- Refreshed the workspace memory confirming the override rationale still holds.