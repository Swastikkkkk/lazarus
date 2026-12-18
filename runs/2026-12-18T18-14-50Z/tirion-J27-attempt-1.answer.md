Done. Job J27 is complete and verified.

## Change
`package.json` — one line: `karma-tap` `^3.0.1` → `^4.2.0` (the latest published version).

## Done condition
`npm outdated` no longer lists `karma-tap` (it's now at the latest 4.2.0). Confirmed twice.

## Install
`LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I ran `npm install` (once). It succeeded **without** `--legacy-peer-deps` — the old `karma-tap@3` capped its `karma` peer at `1.x/2.x`, conflicting with the repo's pinned `karma@6.4.4` (the ERESOLVE source noted in memory). `karma-tap@4.2.0` accepts `karma >=1.0.0`, so the conflict is gone.

## Audit (run once, at the end)
42 vulnerabilities — this repo's existing baseline. I verified the bump introduced **no new** vulnerabilities:
- The one new transitive dep, `babel-polyfill@6.26.0`, is not flagged and doesn't reach any flagged package.
- The critical `babel-template`/`babel-traverse` advisories come from the pre-existing `browserify-istanbul → istanbul-lib-instrument` chain, not this change.
- `karma-tap`'s own flag has advisory range `>=2.0.0`, which already covered the old 3.0.1 (pre-existing, and a transitive `via: karma` flag, not karma-tap's code).

## Notes / assumptions
- `package-lock.json` didn't exist in the repo (it's gitignored); `npm install` regenerated it, but only `package.json` shows in `git status`. No lockfile change to commit.
- **Tests:** `karma-tap` is a dev dependency used only by the browser suite (`tests/browser/karma.conf.js`); there's no standalone test file covering it, and the browser suite is part of the full run I was told not to execute (and needs the repo's stubbed PhantomJS). Instead I sanity-checked that `karma-tap@4.2.0` loads as a karma framework (exports `framework:tap`), all four karma plugins resolve, and it's compatible with karma 6.4.4 / node 22.
- Work is left **uncommitted** on `lazarus/job-J27` for the Surgeon/Verifier. Only `package.json` is modified; `node_modules` and `package-lock.json` are gitignored and untouched by the commit.