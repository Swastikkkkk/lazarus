Done — the work is complete and consistent; wrapping up with the final state.

**What was done:**
1. **Verified the starting point:** `karma` was already at `^6.4.4` in package.json (from prior job J14 on this branch), and a fresh `npm install` (LAZARUS_PATIENT_INSTALL_COMMAND unset, so plain npm install) still showed a braces advisory.
2. **Traced it:** `npm ls` showed karma 6.4.4's own braces is clean (3.0.3); the advisory came through `karma-browserify@5.3.0 → watchify@3.11.1 → chokidar@2.1.8 / anymatch@2.0.0 → micromatch@3.1.10 → braces@2.3.2`. All those parents are at their last majors, so per the job rule I added an npm overrides entry instead of touching parents.
3. **Fix applied** (the only change, `package.json` +1 line, mirroring the existing `glob` override pattern):
   ```json
   "overrides": {
     "braces": "^3.0.3",
     "glob": "^15.0.6"
   }
   ```
4. **Reinstalled** — npm reports every braces instance in the tree is now 3.0.3, and a sanity check confirmed micromatch 3.1.10 still expands and matches globs correctly with braces 3 (`m(['tests/foo.js'], '**/*.{js,json}')` → `['tests/foo.js']`).
5. **Done condition met:** `npm audit` runs and reports **zero mentions of braces** (other unrelated advisories remain in this legacy tree, which is outside this job's scope).

**State left for the Verifier:** one modified file, `package.json`, uncommitted as instructed (the Surgeon commits). No source files touched; no tests broken by the change. package-lock.json is gitignored in this repo, so it holds no tracked change. Nothing remains for this job.