Job J02 complete. The branch holds exactly one change:

**Change** — `package.json`: removed `"coveralls": "^3.0.2"` from `devDependencies`.
- No package.json script or test needed it (`test-cov` already uses `tape` + `nyc`; `test-ci` uses `taper`), so removal was the job-prescribed action — no script swap required.
- Runtime dependencies untouched.

**Verification**
- `LAZARUS_PATIENT_INSTALL_COMMAND` unset → ran `npm install` once (771 packages, clean).
- Smoke test, one file (`tests/test-isUrl.js`) through both script runners: `tape` 17/17 pass, `taper` 18/18 ok — test infrastructure intact. Full suite left to the Verifier.
- `npm audit` run once at the end: **no form-data, qs, request, or tough-cookie advisories at all**, and no critical/high for any of the five. The only remaining trace is a *moderate* `uuid` advisory (GHSA-w5hq-g745-h8pq) via `codecov → teeny-request` — below the done condition's critical/high bar, so I stopped there per "stop as soon as the done condition holds." Remaining 6 high / 1 critical advisories (elliptic chain, `uglify-js` via the `taper → tap` chain, eslint/shelljs chains) belong to other packages/jobs, not this one.

**Notes for the Surgeon**
- `git status`: only `package.json` modified; `node_modules`/`package-lock.json` are gitignored, nothing else to stage.
- Out-of-scope leftovers I deliberately did not touch (not needed for the done condition, and the job limits changes to the dependency): `.travis.yml` still pipes coverage into the now-removed `coveralls` binary (legacy Travis config), and the README coveralls badge.
- Assumption: "night's test command" runners were validated via the single sample file above; if the Verifier's command is `npm run test-ci`/`test-cov`, both runners passed on it.