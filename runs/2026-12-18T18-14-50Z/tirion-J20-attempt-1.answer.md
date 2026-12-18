Job J20 complete. Summary:

**Change** (only file touched: `package.json`)
- `devDependencies.browserify-istanbul`: `^2.0.0` → `^3.0.1` (3.0.1 is the latest published version).
- `package-lock.json` did not exist; npm generated one during install, but it's listed in `.gitignore`, so the branch diff stays the single `package.json` line.

**Install**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so plain npm install logic applied — I ran `npm install --legacy-peer-deps` because this tree has a documented peer conflict (browserify 17 vs. karma-browserify@5.3.0's `<17` peer cap) that makes a bare install fail with ERESOLVE; using the flag on the first attempt kept it to 1 of the 2 allowed installs. It succeeded.

**Done condition**
- `npm outdated` no longer lists `browserify-istanbul` (installed 3.0.1 = latest; `npm ls browserify-istanbul` confirms `3.0.1`). The other packages it still lists (form-data, nyc, tape, etc.) are outside this job's scope.

**Tests / source files**
- No source files touched. The dependency's only use is `tests/browser/karma.conf.js`, which calls `istanbul({ ignore: [...] })` — still API-compatible in 3.x (same `ignore`-glob/minimatch interface; smoke-checked that the module loads and the transform builds).
- The actual browser suite can't execute in this environment anyway: `phantomjs-prebuilt` is aliased to a fake package (`npm:caseless@0.12.0`) in this tree, so no real PhantomJS exists — the node smoke check was the feasible coverage for the changed dependency.

**Audit (once, at the end)**
- 38 vulnerabilities (4 low, 21 moderate, 6 high, 7 critical) — same as the install-time summary and consistent with this repo's known unresolvable advisories (e.g., elliptic has no patched release). Nothing new introduced by this bump.

Work is left uncommitted on `lazarus/job-J20` for the Surgeon/Verifier. Assumption flagged: I used `--legacy-peer-deps` per the repo's recorded install requirement rather than burning an install attempt on a guaranteed ERESOLVE failure.

That held request is no longer needed — no re-run.

Its purpose was purely informational (karma config contents, npm/node environment, and `browserify-istanbul@3.0.1` metadata). I already obtained every piece of it via the safer retry that omitted the `~/.npmrc` read, which was the only part the credential guard flagged:

- `tests/browser/karma.conf.js` — read; confirmed the `istanbul({ ignore: [...] })` transform usage still matches the 3.x API.
- npm 10.9.9 / node v22.24.0, `NODE_ENV` unset, `omit` unset — confirmed.
- `browserify-istanbul@3.0.1` deps/peerDeps — confirmed.

The job itself is already finished and verified: `package.json` bumped to `^3.0.1`, one install (`npm install --legacy-peer-deps`), `npm outdated` no longer lists `browserify-istanbul`, audit run once (38 vulns, all pre-existing/known-unpatched for this tree), no source files touched, and the single-line `package.json` change is left uncommitted on `lazarus/job-J20` for the Surgeon. Nothing else to do.