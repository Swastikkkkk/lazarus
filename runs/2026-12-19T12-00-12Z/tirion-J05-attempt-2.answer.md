**Job J05 complete.** Done condition holds: `npm audit` reports **no advisories for shelljs**.

What was done:
- **`package.json`**: `"standard": "^9.0.0"` → `"standard": "17.1.2"` (exact pin, per the job title). Single-line diff; JSON validated.
- **Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so one plain `npm install` (fresh tree, no node_modules existed). No `package-lock.json` pre-existed; npm created it, but it's gitignored so the branch stays clean.
- **Final `npm audit`** (run once, at the end): zero shelljs advisories. `npm ls standard` → `standard@17.1.2`; `npm ls shelljs` → empty. The audit still lists unrelated advisories (babel-traverse, elliptic, form-data, qs, tough-cookie, uglify-js, uuid) — those are other jobs' concerns, out of scope here.
- **Scope kept clean**: only `package.json` changed (`git status`: ` M package.json`, 1 insertion/1 deletion). No source/test files touched, no test suite run (the change is a devDependency bump and the done condition is audit-based). Nothing committed — work is left on `lazarus/job-J05` for the Surgeon/Verifier.

Retry fix: the previous attempt died on a tool error — the native `read_slice` adapter rejects every argument shape in this environment. I worked around it via `invoke_deferred_tool` (full schema) and confirmed exact file text with `grep` before patching (the display renders the file minified, but it's pretty-printed with `": "` spacing). I saved this quirk to workspace memory so future sessions don't burn the same failure.