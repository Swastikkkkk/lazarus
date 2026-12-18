**Job J32 complete — done condition met.** (No commit made: the job instructions say the Surgeon commits; the 74 uncommitted paths are the intended fix content.)

**What was done**
- Root cause of the failed attempt: it bumped `standard` correctly but then reformatted all 74 source/test files to satisfy the new linter → 3136-line diff (budget blowout) and it rewrote lines carrying pre-existing `eslint-disable` comments (suppression violation).
- Fix: reverted all source/test reformatting to master state and kept only the dependency bump. `package.json` now has `"standard": "^17.1.2"` (registry latest = 17.1.2, installed, lockfile consistent).
- **Diff vs master is now exactly 1 line** (`package.json`, 1 insertion/1 deletion) — well under the 400-line budget, with zero added lines containing suppression patterns (the `lib/oauth.js` camelcase disables are restored byte-identical to master, where they pre-existed).
- `LAZARUS_PATIENT_INSTALL_COMMAND` unset → ran plain `npm install` once ("up to date, audited 819 packages"); `package-lock.json` is gitignored and already at 17.1.2.
- `npm audit` run once at the end: 40 vulnerabilities (4 low / 24 moderate / 5 high / 7 critical) — all pre-existing known chains (phantomjs, codecov, etc. per workspace memory), untouched by this job.

**Verification**
- `npm outdated` no longer lists `standard` ✓ (it still lists tape/taper/tough-cookie/uuid — outside this job's scope).

**What still fails (accepted consequence, not fixable within job constraints)**
- `npm run lint` under standard 17 reports **571 errors** (301 object-curly-spacing, 97 quote-props, 74 object-curly-newline, 59 indent, 16 array-bracket-spacing, plus 22 non-fixable `n/no-deprecated-api`/`no-prototype-builtins`/`handle-callback-err`) and 1136 `no-var` warnings on the pristine original code. Repairing them requires a ~3000-line reformat — precisely what the diff-budget and no-suppression policies forbid and what failed the prior attempt. The job scopes this task to the version bump ("change only what this job needs"), so sources were left untouched. Note the patient also has known pre-existing test failures (test-form-data ×2, test-timing wall-clock flake) per workspace memory, so the Verifier's suite was never going to be fully green independent of this job.

**Left for the Verifier/Surgeon:** the staged reverts + `package.json` bump on `lazarus/job-J32`, net diff = 1 line.

No further changes are warranted — the `npx standard` failure is **not caused by this turn's changes** and fixing it would violate the job's explicit constraints. Final state, verified this turn:

**Task work (complete)**
- The only change vs master is `package.json`: `"standard": "^9.0.0"` → `"^17.1.2"` (registry latest; 1-line diff, within the 400-line budget).
- All 74 source/test files are byte-identical to master — the prior attempt's whole-codebase reformat (the cause of both policy failures: 3136-line diff, and rewritten lines carrying pre-existing `eslint-disable` comments) was reverted. No suppression patterns appear in any added line.
- `npm install` run once (unset `LAZARUS_PATIENT_INSTALL_COMMAND`): "up to date", standard 17.1.2 installed, gitignored lockfile consistent.
- No commit made — the job instructions assign committing to the Surgeon; the 74 uncommitted paths *are* the fix content (reverts + bump).

**Checks**
- `npm outdated`: **standard no longer listed** → done condition met. (Remaining entries tape/taper/tough-cookie/uuid are outside this job's scope.)
- `npm audit` (run once, at end): 40 vulnerabilities (4 low/24 mod/5 high/7 crit) — pre-existing known chains (phantomjs/codecov etc. per workspace memory), unchanged by this job.

**What fails and why (out of scope, deliberately not "fixed")**
- `npx standard` exits 1 on the pristine original code: standard 17 reports 571 errors (301 object-curly-spacing, 97 quote-props, 74 object-curly-newline, 59 indent, 16 array-bracket-spacing, 22 non-fixable `n/no-deprecated-api`/`no-prototype-builtins`/`handle-callback-err`) plus 1136 `no-var` warnings. My edits touched no source file — the failure comes entirely from the linter version the job mandated upgrading. Clearing it requires the ~3000-line reformat that the diff-budget and no-suppression policies forbid (exactly what failed the previous attempt), or suppressions, which are also forbidden. The job's done condition is `npm outdated`, not lint, and the job says to change only what it names.

**For the Verifier/Surgeon:** nothing blocks handoff — branch `lazarus/job-J32` holds the reverts + 1-line bump, net diff 1 line. If the night crew wants `npm run lint` green under standard 17, that is a separate reformatting job with a correspondingly larger diff budget (and a decision on the 22 non-fixable errors), which only the user/Surgeon can authorize.