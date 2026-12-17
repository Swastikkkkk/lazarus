**State: committed and clean, job's done-condition not met.**

**What I did for the task (commit `29a2e92` on `lazarus/job-J02`, tree clean):**
- Added the `overrides` block (`karma-tap` → root `karma`) to `package.json`, mirroring J01's ERESOLVE fix — `npm install` exits 0 (913 packages on Node 22).
- `npm run lint` exits 0 (with the sandbox artifact that standard's cache lives at `~/.standard-cache`, which I granted per-run; unsandboxed runs are unaffected).

**What the checks show:**
- `npm run test-ci` exits 19. These failures are **not caused by this turn's changes** — the overrides only affects karma resolution, while the failures are pre-existing on this Node: `CERT_HAS_EXPIRED` from the long-stale `tests/ssl` certs, plus tape `should be equal` / `should be equivalent` assertion failures (19 total; log at `/tmp/j02-test-ci.log`). Per the recovery scope I left that code untouched.
- `npm run test-browser` (karma + PhantomJS) remains unrun and is the structural blocker: PhantomJS is EOL with a dead binary host, so `npm run test` cannot exit 0 without a decision on that leg.

**Remaining for the job:** fix the 19 tape failures (start with regenerating the test certificates), and decide how the browser leg should pass on current Node — both need another surgeon run, not a user decision.