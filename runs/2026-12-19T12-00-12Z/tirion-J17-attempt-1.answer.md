Wrapping up — no commit is made, per the job's explicit instruction ("do not commit; the Surgeon commits your changes"). The single uncommitted path `lib/tunnel.js` is exactly the intended deliverable, left on `lazarus/job-J17` for the Verifier. Final covering check already ran clean (exit 0).

## Done for the task (J17 — SonarQube `javascript:S7727` in `lib/tunnel.js`)

**The change** (+3/−1, the only modification, uncommitted as instructed):
```js
-  proxyHeaderExclusiveList.forEach(request.removeHeader, request)
+  proxyHeaderExclusiveList.forEach(function (header) {
+    request.removeHeader(header)
+  })
```
A function is no longer passed directly to `.forEach()` — the callback is now a function expression, matching the file's ES5 style (same pattern as the adjacent `reduce`/`filter`). Behavior-preserving: `request.removeHeader` is still invoked as a method on `request` with each exclusive header name. This was the file's only `forEach`, so the done condition holds.

**Checks that pass:**
- `node tests/test-proxy-connect.js` — **5/5 pass, exit 0** (just re-run). This is the direct covering test: `tunnel: true` + `proxyHeaderExclusiveList`, asserting the exact CONNECT/GET header blocks produced by this code path.
- `node --check lib/tunnel.js` — syntax OK.

**Checks that fail, and why (all pre-existing on master, none caused by this change — left untouched per the recovery guidance):**
- `./node_modules/.bin/standard lib/tunnel.js` exits 1: 26 findings, **none on the changed lines 163–165** — all on untouched code (file-wide `no-var` warnings, `indent` error at line 117, `url.parse` deprecation at line 140). Proven pre-existing: a `git stash` baseline showed unmodified HEAD exits 1 with an identical findings set (only two warning line numbers shift +2). The installed `standard` (17.1.2) exactly matches the repo's pin, and whole-repo lint fails across `index.js`/`request.js` etc. — the patient's ES5 source simply doesn't pass `standard`. Fixing that debt would mean changing unrelated code, which this job forbids.
- `tests/test-tunnel.js` crashes with `CERT_HAS_EXPIRED` after 3 passes: the checked-in test CA certs expired (`ca.crt` 2022-02-27, `client.crt` 2021-11-21). Output is byte-identical with and without the change; the crashing test exits before reaching the changed line. Saved as a project memory baseline.

**What remains:** nothing for me — the Verifier runs the full suite and the Surgeon commits. Environment note: the worktree had no `node_modules`; I copied it from the base checkout (same commit, `package.json` unchanged) to run tests; it's gitignored and won't be committed.

No further action is warranted this turn — the work is complete and every check has been run; repeating them is prohibited, and the flagged `standard` failure is provably outside this task. Final state:

## Task (J17): complete
**The fix** — `lib/tunnel.js:163`, +3/−1, the only modified path, left uncommitted on `lazarus/job-J17` as the job requires ("do not commit; the Surgeon commits"):
```js
-  proxyHeaderExclusiveList.forEach(request.removeHeader, request)
+  proxyHeaderExclusiveList.forEach(function (header) {
+    request.removeHeader(header)
+  })
```
No function is passed directly to `.forEach()` anymore (the file's only `forEach`), so SonarQube `javascript:S7727` is cleared. Semantics preserved: `request.removeHeader` is still called on `request` with each exclusive header name; style matches the file's existing ES5 `reduce`/`filter` callbacks.

## Checks
**Pass:**
- `node tests/test-proxy-connect.js` — 5/5, exit 0 (final run last turn; tree unchanged since). The direct covering test for this code path (`tunnel: true` + `proxyHeaderExclusiveList`, exact CONNECT/GET header assertions).
- `node --check lib/tunnel.js` — syntax OK.

**Fail, pre-existing on master, not fixed per the recovery rule "do not change unrelated code to make the check pass":**
- `./node_modules/.bin/standard` (whole repo and `lib/tunnel.js`) exits 1. Evidence it's not from my change: unmodified HEAD exits 1 with an identical findings set (git-stash baseline; only two warning line numbers shift +2); zero findings on changed lines 163–165; whole-repo failure spans `index.js`, `request.js`, etc. (the patient's ES5 source vs. `no-var`); installed `standard` 17.1.2 exactly matches the repo's own pin, and the repo has no eslint config overriding it. Fixing this would require rewriting unrelated code repo-wide — outside this job.
- `tests/test-tunnel.js` — crashes with `CERT_HAS_EXPIRED` after 3 passes: checked-in fixture certs expired (`ca.crt` 2022-02-27, `client.crt` 2021-11-21). Byte-identical output with and without my change; the crashing test returns before the changed line. Recorded in project memory as baseline.

## What remains
Nothing for me or the user to decide: the Verifier runs the full suite (it will see the two pre-existing failures above, present on master), and the Surgeon commits `lib/tunnel.js`. The only workspace change is the intended one (`M lib/tunnel.js`); the copied `node_modules` is gitignored.