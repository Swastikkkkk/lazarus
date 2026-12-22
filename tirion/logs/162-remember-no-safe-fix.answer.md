All green. The task is complete — no commit is made, per the standing rule that the workflow commits.

## What changed

**New memory** — `src/memory/no-safe-fix.ts`:
- Keeps `no-safe-fix.json` in `LAZARUS_STATE_DIR` (default `runs/state`, like the lessons). Entry: `{ file, rule, lineHash, reason, nightId }`, where `lineHash` is the SHA-256 of the trimmed source line, so an entry holds only while that code is unchanged.
- `rememberNoSafeFix(job, reason, options)` — stores a no_safe_fix job's findings; same file+rule+lineHash stored once (a later refusal updates reason/nightId); findings without a line or with an unreadable source line are never stored; writes via temp file + rename.
- `splitKnownNoSafeFix(issues, options)` → `{ open, known }`; a missing/broken file means nothing is known; a changed source line makes the finding open again.

**Night wiring** — `src/night.ts`:
- When a job ends `no_safe_fix`, its findings are remembered (a memory failure logs `night.no_safe_fix_memory_failed` and never fails the night).
- Before the first plan and every fix-round plan, known findings are removed from `vitals.sonar.issues` for the planner only — the vitals object, log and report stay complete — with one `planner.known_no_safe_fix` event (`{ findings: [{ file, rule, reason, nightId }] }`) per plan that had any.

**Morning report** — `src/nurse/`: chart model carries `knownNoSafeFix` (read from the memory file by `morning.ts`); Markdown and HTML get a "Known, no safe fix" section listing file, rule, reason and the finding night; no section when there are none. The chat card (`src/handover/card.ts`) gets at most one line, e.g. "🧠 2 known findings with no safe fix, unchanged". Nothing is hidden from SonarQube — no suppression, no status change.

## Verification

- `npm run build` (tsc), `npx tsc --noEmit`: clean.
- `npm run test:coverage`: **1679 tests passed** (1662 before, +17 new), 0 skipped. Coverage **97.41% lines / 89.04% branches** overall (baseline 97.37 / 88.92; floors 97.4 / 88.4 met).
- Changed-file coverage: `no-safe-fix.ts` 100% lines/branches; the new night, nurse and card paths are covered by the new tests (`test/memory/no-safe-fix.test.ts`, `test/night-no-safe-fix.test.ts`, `test/nurse/known-no-safe-fix.test.ts`, plus card-fixture updates): remember and recognise, changed line reopens, broken/missing file, no duplicates, both planning paths, reports with and without the section, card line present/absent.

One note: `tirion/logs/162-remember-no-safe-fix.answer.md` is untracked in the workspace — a workflow artifact I left untouched (`tirion/` is out of scope).