Done — J03's done condition holds.

**Change:** `package.json` only — `"standard": "^9.0.0"` → `"standard": "17.1.2"` (exact, as the job specified). No lockfile existed; npm install created one but it's gitignored, so the only tracked change is the one-line package.json edit. No source/test files touched, nothing committed.

**Verification:**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I ran plain `npm install` once — succeeded (813 packages).
- Final `npm audit` (run once, at the end): **no shelljs advisories** — the word doesn't appear anywhere in the audit output. `npm ls` confirms `standard@17.1.2` installed with no shelljs in its tree.
- 36 unrelated advisories remain (qs, etc.) — out of scope for this job.

**No tests run:** the change is a devDependency lint-tool bump; no test file covers it, and per instructions the night's test command doesn't run lint, so there was nothing in the "one or two covering test files" allowance to run.