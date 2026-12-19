Done. The J10 fix is complete and verified:

**State**: `lib/helpers.js` lines 53–55 in `version()` now use `Number.parseInt(numbers[i], 10)` — the exact minimal 3-line change (commit `66c4b1a` on `lazarus/job-J10`, authored by Surgeon). A grep confirms no bare `parseInt` remains anywhere in the file, so all three S7773 smells are cleared. The worktree is clean; nothing further to commit (per instructions, the Surgeon owns commits).

**Verification** (only the covering test, not the full suite):
- `npx tape tests/test-agent.js` — the one test file that exercises `helpers.version` (lines 78–96): **20/20 pass**.
- `npx standard lib/helpers.js` — exit 0; only pre-existing `no-var` warnings that predate this change (same style as the rest of the file, untouched by the fix).

Assumption noted: the prior attempt's "file changed; final SonarQube check deferred to gate" failure required no code change — the committed diff is already precisely the requested fix, so the gate's SonarQube re-check should now report none of the three issues.