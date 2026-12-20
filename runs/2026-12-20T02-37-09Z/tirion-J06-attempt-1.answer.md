Done. Job J06 complete — the change is on `lazarus/job-J06`, uncommitted for the Surgeon.

**Change** (the only edit):
- `package.json`: `"tape": "^4.6.0"` → `"tape": "^5.11.0"` (latest on the registry)

**Verification:**
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I ran `npm install` (1 of max 2 installs; `node_modules` was absent in this worktree). 742 packages installed.
- **Done condition met**: `npm outdated` exits 0 with no output — tape is no longer listed; `npm ls tape` shows `tape@5.11.0`.
- Ran one tape-covered test file, `tests/test-isUrl.js`: **17/17 pass** under tape 5. No source/test changes needed.
- `npm audit` run once at the end: 25 pre-existing vulns (4 low, 21 moderate), all in transitive deps of unrelated dev tooling (codecov→teeny-request→uuid, nyc/test-exclude→minimatch). None involve tape, and fixing them would mean changing other dependencies — out of scope for this job.

**Notes/assumptions:**
- No `package-lock.json` existed before; `npm install` generated one (untracked). My attempt to remove it was held by permission policy, so I withdrew the request and left it — it's a standard install artifact pinning tape 5.11.0; the Surgeon can commit or ignore it.
- Did not run the full test suite (Verifier's job); no lint run, per instructions.