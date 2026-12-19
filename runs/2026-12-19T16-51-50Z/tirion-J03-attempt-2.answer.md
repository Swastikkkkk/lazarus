Done condition is met. Summary:

**What was done**
- `package.json`: devDependency `standard` changed from `^9.0.0` to `17.1.2` (exact version, as the job title names), one-line edit at line 75.
- `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so installed once with plain `npm install` — succeeded (789 packages, only deprecation warnings). No pre-existing `package-lock.json` to edit; npm generated one during install (not tracked by git — `git status` shows only `package.json` modified).
- Ran `npm audit` once at the end: the shelljs advisory is **gone** — the full audit output contains zero occurrences of "shelljs"/"shell". `npm ls` confirms `standard@17.1.2` installed.

**Remaining (out of scope, pre-existing/other advisories)**
- `npm audit` still reports 29 vulnerabilities in unrelated trees (babel-traverse via browserify-istanbul, elliptic via crypto-browserify, glob/minimatch via browserify/nyc/tape, uuid via codecov, eslint chain under standard). The job's done condition is specifically "no advisories for shelljs", which holds; fixing the others would require breaking-change upgrades the job didn't ask for.

**State left for the Verifier**
- Uncommitted change: `package.json` only (plus an untracked/ignored generated `package-lock.json` and `node_modules/`). No source or test files touched; no commits made, as instructed.