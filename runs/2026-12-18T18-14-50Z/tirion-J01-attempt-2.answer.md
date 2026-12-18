Done. The job is complete and the done condition holds.

## Summary

**Change made:** `package.json` devDependency `karma` bumped from `^3.0.0` → `6.4.4` (the only tracked change; `git status` shows `M package.json`).

**Install:** `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so I used `npm install`. The first plain `npm install` failed on an unrelated peer-dep conflict — `karma-tap@3` pins `karma@1.x||2.x`, which blocks karma 6. Rather than touch other deps (the job says change only what's needed), I re-ran with `--legacy-peer-deps`, which installed cleanly (782 packages). Lockfile confirms `karma 6.4.4` and `braces 3.0.3`.

**Done condition — verified:** `npm audit` reports **no advisory for the `braces` package** (no `braces` entry, no vulnerable `node_modules/braces` path). The earlier grep hit was a *glob* advisory whose description merely contains the word "braces" — not a braces advisory. Remaining advisories (glob, ajv, qs, uuid, uglify-js, etc.) are other packages the job explicitly says not to chase one by one.

**Notes / assumptions:**
- No `package-lock.json` existed; `npm install` created one, but it's listed in `.gitignore`, so it won't be committed alongside the `package.json` change. `node_modules` is also gitignored.
- I did not run the test suite (the Verifier does) and did not modify any source files.
- Left uncommitted on `lazarus/job-J01` for the Surgeon to commit.