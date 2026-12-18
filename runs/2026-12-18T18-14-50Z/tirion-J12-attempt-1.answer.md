Job J12 complete. Summary:

**Change** (only tracked file: `package.json`)
- Added `"js-yaml": "3.15.3"` to the `overrides` block. The tree had been resolving js-yaml **3.14.1** through five transitive parents (codecov, coveralls, istanbul via karma-coverage, nyc, eslint via standard).
- Version choice: npm view used once (3.x tops out at 3.15.3). Advisory data (GitHub Advisory DB + registry bulk endpoint) shows 5 advisories on the 3.x line with the highest patched version 3.15.2; **3.15.3** — newest in the current major — is clean against all of them (GHSA-5p4m-2wfm-xmqj, GHSA-2883-xcg3-v3hh, GHSA-52cp-r559-cp3m, GHSA-h67p-54hq-rp68, GHSA-mh29-5h37-fv8m).

**Install**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset. Plain `npm install` fails with ERESOLVE (karma-tap peer `karma@1.x||2.x` vs root karma 6.4.4), so per this repo's documented workaround I used `npm install --legacy-peer-deps --no-audit --no-fund` (with `--no-audit` so audit ran only at the end). No pre-existing lockfile; npm generated `package-lock.json`, which is gitignored here and present on disk for the Verifier.

**Verification**
- `npm ls js-yaml --all`: 3.15.3 `overridden`/`deduped` at all five parents.
- Smoke test: js-yaml 3.15.3 `load`/`dump` round-trip works.
- `npm audit` run once at the end: **no js-yaml advisories** (grep for `js-yaml` in the audit output: zero matches) — done condition holds. Audit still exits 1 on 40 pre-existing non-js-yaml advisories (e.g. tough-cookie, and elliptic, which per repo memory has no patched release); those are outside this job's scope.

**Not done / notes**: No commit made, per instructions (Surgeon commits); `git status` shows one uncommitted path, `package.json`. No source files touched; no test files cover the dev-dep pin, so the node smoke check substituted — the Verifier runs the suite. Saved a project memory (`js-yaml-override-pin-3153`) matching the repo's existing pin-memory pattern.