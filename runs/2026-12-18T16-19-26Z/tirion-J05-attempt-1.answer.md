Done. Job J05 complete:

**Change:** `package.json` — `"standard": "^9.0.0"` → `"standard": "17.1.2"` (the only tracked file modified; the diff is one line).

**Install:** `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so plain `npm install` was tried first; it failed on a pre-existing ERESOLVE peer conflict (karma-tap@3 wants karma 1.x/2.x vs. the project's pinned karma 6.4.4), unrelated to this upgrade. Per the repo's established workaround, retried once with `--legacy-peer-deps` — succeeded (793 packages). That's 2 installs, within the limit.

**Done condition verified:** `npm audit` run once at the end — **shelljs advisories: none**. (Audit still reports 46 pre-existing advisories in unrelated legacy deps — nyc, karma, browserify, uuid, etc. — which were there before this change and are outside this job's scope.)

**Sanity check:** `node_modules/.bin/standard --version` → 17.1.2, installed cleanly. No source files touched, no test suite run (left for the Verifier). `package-lock.json`/`node_modules` are gitignored by the repo, so the branch carries only the one-line `package.json` change, ready for the Surgeon to commit.