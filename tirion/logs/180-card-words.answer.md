Done. Only the five allowed files changed (`tirion/logs/...answer.md` is the workflow's own log, untouched by me). Per the standing rules, the workflow commits — I did not run `git commit`.

**What changed**

- **`src/handover/card.ts`**
  - New exported `plainTitle(title, done)`: a small table of anchored, repeat-free patterns (failing tests, update, upgrade, added tests, SonarQube vulnerability/bug/code smell, devDependency removal) with done/undone phrasings; `<file>` is the last path part; any other title comes back unchanged.
  - Card lines use it: `done=true` on ✅, `false` on 🙋 and 🛑; 🛑 lines end with ` · no safe fix`; the 60-char cut stays (applied after `plainTitle`).
  - `buildChatCard(model, { siteUrl })`: with a site and a known `runStamp`, every job line links to `siteUrl/nights/<runStamp>/<jobId>`, and `✅ and N more` links to `siteUrl/nights/<runStamp>#fixes`; without them, ✅ lines link to their http commitLink as today and the rest stay plain. `cli-report.ts` passes `siteUrl`.
  - At most 3 ✅ lines, then `✅ and N more`; failing-tests and upgrade jobs are stably sorted ahead of added-tests jobs, everything else keeps its order.
- **`src/nurse/chart.ts`** — `MorningModel.stillFailingFiles?: string[]`, filled from the last `triage.vitals` (`detail.tests.failedGroups[].file`, deduplicated) only when that event comes after the last job event; absent otherwise. Reports do not read it. The card drops a 🙋 job titled `Fix the N failing tests in <path>` when the list is known and lacks `<path>`; unknown drops nothing.

**Checks** (changed tests first, then the full sequence): `card.test.ts` 57 passed, `chart.test.ts` 24 passed; `npm run build` ✓; full suite with coverage ✓ — **1864 tests, 0 skipped**; `npx tsc --noEmit` ✓.

**Coverage of touched files:** `card.ts` 100% lines (97.2% branches), `chart.ts` 97.6% lines, `cli-report.ts` 98.1% lines.