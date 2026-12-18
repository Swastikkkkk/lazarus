Job J25 complete. Summary:

**Change made** (the only file touched):
- `package.json`: `"karma-cli": "^1.0.0"` → `"karma-cli": "^2.0.0"` (2.0.0 is the latest published version)
- No `package-lock.json` edit needed — none existed in the repo, and it's gitignored, so npm's generated one stays untracked

**Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so used `npm install --legacy-peer-deps` (the repo's established convention — verified the conflict is pre-existing: `karma-tap@3.0.1` peer-requires `karma 1.x.x` while the repo pins `karma 6.4.4`). One install, not two.

**Done condition verified**: `npm outdated` no longer lists karma-cli (karma-cli@2.0.0 installed and satisfies the range). The remaining outdated entries (karma-coverage, tape, nyc, etc.) are pre-existing and outside this job's scope.

**Verification**:
- Smoke-checked the changed dep: `./node_modules/.bin/karma --version` → `6.4.4`, exit 0 — karma-cli 2.0.0 correctly resolves and spawns the locally pinned karma, which is exactly how `tests/browser/start.js` uses it (`spawn('karma', ...)`)
- No test files cover karma-cli itself (the `tests/test-*.js` suite exercises the `request` library), so no test-file runs were needed; source files untouched
- `npm audit` run once at the end: 42 vulnerabilities, all pre-existing in this legacy tree (uuid via codecov/teeny-request, nyc, etc. — consistent with the known unfixable advisories for this repo). karma-cli and its single dep (`resolve ^1.3.3`) are not flagged; the bump adds nothing new

Work left uncommitted on `lazarus/job-J25` for the Surgeon: `M package.json` (+1/-1).