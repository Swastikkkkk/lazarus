**J03 status: done-condition NOT met — blocked by the no-downgrade constraint. Reporting before the limit.**

**What was done**
- `package.json`: `karma-phantomjs-launcher` bumped `^1.0.0` → `^1.0.4` (newest in the current major, per the job title). Left uncommitted for the Surgeon, as required.
- Resolved the tree (`npm install --package-lock-only`; a full install didn't fit the time budget — the lockfile is gitignored anyway) and ran **one** `npm audit` as the covering check.

**Audit result (the blocker)**
All target advisories are still present, and npm's *only* suggested fix for every one of them — extract-zip (high), form-data (critical), qs, request (critical), tough-cookie, uuid, plus karma-phantomjs-launcher and phantomjs-prebuilt themselves — is `karma-phantomjs-launcher@0.2.3` with `isSemVerMajor: true`. That is the downgrade the job explicitly forbids. Key facts:
- The vulnerable packages are transitive via `karma-phantomjs-launcher → phantomjs-prebuilt → extract-zip ~1.5.0 / request ~2.67.0 → form-data, qs, tough-cookie, uuid`.
- Their vulnerable ranges are `*` (extract-zip, request) or `<=2.5.5`/`<=6.15.5`/`<4.1.3`/`<11.1.1` — so an npm `overrides` entry forcing newer versions of those packages cannot clear them either; the advisories only disappear if the whole `phantomjs-prebuilt` chain leaves the tree, which only happens at 0.2.3.
- Bumping within 1.x (1.0.4, already what `^1.0.0` resolves to) provably cannot change this: all 1.x versions depend on `phantomjs-prebuilt ^2.1.x`.

**What remains / recommendation for the Surgeon**
- The done condition ("no advisories for extract-zip") is unsatisfiable without either (a) downgrading to 0.2.3, which the job forbids, or (b) removing the phantomjs toolchain from the tree (out of scope for this job). I'd treat J03 as blocked-on-policy rather than failed work.
- Workspace left consistent: only `package.json` modified (the generated `package-lock.json` is gitignored), no source files touched, no tests run, nothing committed.