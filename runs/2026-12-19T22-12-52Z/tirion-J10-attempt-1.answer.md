Done. Job J10 complete:

- **Change**: `lib/helpers.js` lines 53–55 — the three bare `parseInt` calls in `version()` replaced with `Number.parseInt(numbers[i], 10)` (SonarQube javascript:S7773). Diff is exactly +3/−3 in that one file; nothing else touched, left uncommitted on `lazarus/job-J10` for the Surgeon.
- **Verification**: installed deps (worktree had no `node_modules`), confirmed `version()` returns `{"major":22,"minor":24,"patch":0}`, and ran the one covering test file `tests/test-agent.js` — 20/20 pass. Full suite left for the Verifier as instructed.