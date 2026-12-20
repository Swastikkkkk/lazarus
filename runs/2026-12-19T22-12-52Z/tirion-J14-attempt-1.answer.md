Done. Job J14 is complete:

- **Change**: `lib/oauth.js` line 82 — replaced the bare `.sort()` in `OAuth.prototype.concatParams` with an explicit comparator using `String.localeCompare`, the exact fix SonarQube's javascript:S2871 prescribes. This is the only `.sort(` in the file, so no other S2871 sites remain there.
- **Verification** (covering checks only, per instructions):
  - `node tests/test-oauth.js` — 45/45 pass (the OAuth suite exercises `concatParams` through request signing).
  - `npx standard lib/oauth.js` — lint clean (the earlier failure was only standard's cache write outside the sandbox; rerun with that dir granted passed).
- **Left for the Surgeon**: the single uncommitted path `lib/oauth.js` on `lazarus/job-J14`, uncommitted as instructed. No other files touched; node_modules was installed in the worktree for testing and is gitignored.

Nothing remains; no failures.