Done. All work is complete and verified; nothing was committed because the task rules say the workflow commits, not me.

**What changed** (all in `src/` and `test/`, exactly the flagged findings):

- **S8786 — trailing-character regexes** (4 sites): new `src/text.ts` with `trimTrailing(text, characters)` — a plain end-of-string loop, no regex. Now used in `src/night.ts:266` and `src/jira/client.ts:116` (`JIRA_BASE_URL` trailing slashes) and `src/jira/titles.ts:43/49` (trailing `.,;:`).
- **S8786 — `planner.ts:280`**: `/<\s*=?\s*(\d+)/` replaced by exported `upperBoundMajor(range)` — a linear scan over every `<` that skips whitespace, one optional `=`, and reads digits, so it matches the regex's result for every input (including ranges whose first `<` has no digits).
- **S8786 — `verifier.ts:841`**: the split regex replaced by exported `splitPackageNames(text)` — a linear scanner honoring the same word boundaries: same names for `"a, b"`, `"a and b"`, `"a, b, and c"`, `"a"`; `"android-x"`/`"command-line-args"` stay whole; `"andy"`, `"xand"`, `"and b"`, `"x,and y"` behave exactly as the old alternation did.
- **S6959 — `github.ts:131`**: `reduce` now carries `folderNames[0]` as initial value; the empty-list early return is kept.
- **S7773 — `night.ts:1018/1019`**: `parseInt` → `Number.parseInt`.

**Tests**: new `test/text.test.ts` (nothing-to-trim, some, all, empty string); 8 new verifier tests (direct `splitPackageNames` table incl. all required cases, plus two end-to-end `checkDoneCondition` cases for `"a, b, and c"` and hyphenated names); 7 new planner tests (direct `upperBoundMajor` table incl. whitespace/`=`/multi-`<`/null branches, plus one end-to-end `planJobs` case with a spaced range). No existing test was changed, skipped, or weakened.

**Verification**: `npm run build` (tsc) clean; `npm run test:coverage` — **1475/1475 tests pass** (44 files, 0 skipped). Coverage: overall **97.42% lines / 88.47% branches** (above the 97.4/88.4 floor); touched files: `src/text.ts` 100% lines+branches, `planner.ts` 98.8% lines / 91.1% branches, `verifier.ts` 99.4% / 91.4%, `titles.ts` 94.8% lines, `client.ts` 100% lines, `github.ts` 97.4% lines, `night.ts` 92.5% lines — the uncovered lines in each are pre-existing, none in the new code.

**Notes**: the run's own log file `tirion/logs/available-models.txt` shows as modified in `git status` — that's the harness writing it, not my edit; I left it untouched. The SonarQube gate itself runs in CI, but every flagged rule is resolved structurally (no backtracking regexes, no bare `parseInt`, no seedless reduce).