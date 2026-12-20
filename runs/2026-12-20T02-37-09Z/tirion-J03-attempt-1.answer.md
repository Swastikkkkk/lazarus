Done. Job J03 complete:

- **Change**: `package.json` devDependency `standard` `^9.0.0` → `17.1.2` (the version named in the job title). No source or test files touched.
- **Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so one plain `npm install` (no lockfile existed; the generated `package-lock.json` and `node_modules` are gitignored, so nothing else lands in the commit).
- **Verification**: `npm audit` reports **no advisories for shelljs** (0 matches) — done condition holds. Remaining audit output shows 25 unrelated vulnerabilities (4 low, 21 moderate) from other packages, out of scope for this job.

The branch `lazarus/job-J03` carries the single `package.json` change for the Surgeon to commit; work stopped as soon as the done condition held.