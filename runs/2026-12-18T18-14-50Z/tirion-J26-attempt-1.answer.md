Attribution is conclusive — the bump introduced no new vulnerabilities:

- `istanbul-lib-instrument` (critical): affected range `<=1.10.2`, effected only by **browserify-istanbul** (pre-existing dep, pins 1.10.2). karma-coverage's 5.2.1 is outside the range.
- `istanbul-lib-source-maps` (moderate): affected `<=4.0.0-alpha.5`, effected only by **nyc** (pre-existing, has 3.0.6). karma-coverage's 4.0.1 is clean.
- `babel-traverse`/`babel-template` critical and `rimraf`-via-glob chains all hang off pre-existing deps (browserify-istanbul, nyc, karma, flat-cache).

The job is complete. Summary:

**Change made** (only file): `package.json` — `"karma-coverage": "^1.0.0"` → `"^2.2.1"` (latest is 2.2.1). No lockfile existed; npm generated one during install, and it's gitignored, so `git status` shows only the package.json edit. No source files touched.

**Install** (2 attempts, at the limit): plain `npm install` failed with ERESOLVE from karma-tap@3.2.1's peer cap (`peer karma@"1.x.x || 2.x.x"` vs karma 6.4.4) — a pre-existing conflict unrelated to this job; `npm install --legacy-peer-deps` succeeded (773 packages).

**Done condition**: `npm outdated` no longer lists karma-coverage. Remaining entries (karma-tap, mime-types, nyc, qs, rimraf, standard, tape, taper, tough-cookie, uuid) are other packages, each already at the version its package.json range requires. karma-coverage 2.2.1 is installed.

**Verification**:
- Smoke-checked the new version's plugin exports against what `tests/browser/karma.conf.js` uses: `preprocessor:coverage` and `reporter:coverage` both present — the 1.x→2.x config surface is intact.
- Ran the full browser suite? No — it can't run in this environment anyway: `phantomjs-prebuilt` is aliased to `caseless@0.12.0` (the existing advisory workaround), so there is no PhantomJS binary. The tape `test-ci` suite doesn't use karma-coverage at all, so no test file covers this change beyond the config smoke check.
- `npm audit` once at the end: 41 vulnerabilities, all tracing to pre-existing chains (documented in repo memory: elliptic with no patched release, phantomjs/teeny-request, rimraf-glob, etc.). None introduced by the karma-coverage bump — see attribution above.

Work is left uncommitted on `lazarus/job-J26` for the Surgeon/Verifier.