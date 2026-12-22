Time is up — final status.

**What changed (all source edits are in, `npx tsc --noEmit` clean; no commit made — standing rules forbid committing from this run, the workflow commits):**

- **`src/agents/test-names.ts` (new)** — `canonicalTestName()` rewrites only the assertion after the last `" > "`, for the 8 tape-5 renamed messages, exactly or after `".end() already called: "`. Fixed a slicing bug (names without a separator were cut by 2 chars).
- **`src/agents/verifier.ts`** — baseline and retry comparisons now count by canonical name on both sides (real names are preserved for reporting, so nothing really broken passes); rejection reason lists up to 10 new failures; `DoneConditionContext` gained `failedNames`/`newFailures`, filled by `verifyJob` after retry and flaky check; new done condition `TARGET_TESTS_DONE_CONDITION` with outcomes: all fixed → passed; partly fixed + no new failures → passed with `"fixed N of M target tests; K still fail: …"` note; none fixed / new failures / missing targetTests or failedNames → failed; plus exported `isPartialFixNote`.
- **`src/night.ts`** — `preCheckJob` handles the new condition (one patient test run; already_done when no target test fails; timeout/unreadable names with non-zero exit → run as normal); second pass (both places) retries verification/gate `needs_human` jobs once, durably marked `secondPassRetried` so a resume never runs them a 4th time; `job.partial { jobId, note }` logged right after the merge for partly fixed jobs.
- **Tests** — new `test/agents/test-names.test.ts`; verifier tests for the real tape case (34 renamed + 1 new → exactly 1 new failure), real-name reporting, 10-name cap, and all target-condition outcomes; the two night tests asserting "no second pass after verification/gate" updated to the new rule.

**What remains / still failing (not verified after the last fix — the run limit hit before a re-run):**

1. **Two pre-existing night tests fail with the surgeon called 4× instead of 3×** (`night.test.ts:440`, `:589`, "marks a job needs-human after two failures…"). I did not get to identify the root cause — this needs investigation first; per the edit reminder it may be a code bug in the second-pass path, not a test to change.
2. The new-night tests I had drafted but not yet added: `job.partial` event, target-test pre-check paths (already_done / still failing / timeout / unreadable / install failure), the resume 3-run cap, and a fix-round second-pass test.
3. Coverage re-measure (`npm run test:coverage`) was not re-run after the changes; baseline was 1507 tests, 97.45% lines / 88.65% branches, and new code is not yet fully branch-covered until the missing tests above land.

Uncommitted paths: `src/agents/test-names.ts`, `src/agents/verifier.ts`, `src/night.ts`, `test/agents/test-names.test.ts`, `test/agents/verifier.test.ts`, `test/night.test.ts` (plus the pre-existing empty `tirion/logs/145-verify-progress.answer.md`, untouched).

Re-ran the tests after the fix: `test/agents/test-names.test.ts` now passes (6/6) — the earlier failures there were a real bug in my `canonicalTestName` (names without a `" > "` separator were sliced by 2 characters), now fixed, plus one wrong expectation of mine corrected. `npx tsc --noEmit` is clean over all changes.

What the checks still show, unverified after the last edits because the run limit hit:

- **Failing, caused by this turn's changes:** two pre-existing night tests (`night.test.ts:440`, `:589`, "marks a job needs-human after two failures…") expected 3 surgeon calls and got 4 under the new second-pass rule. Root cause not yet identified — it may be a genuine bug in my second-pass/marker path rather than a test to change, and I had no time left to investigate. This is the first thing to fix.
- **Not yet re-run:** the updated second-pass tests in `night.test.ts` (J03 now retried; verification/gate jobs retried once with the durable `secondPassRetried` marker) and the new verifier tests (tape case, real-name reporting, 10-name cap, target-condition outcomes) — they were written against the implementation but never executed after the final corrections.
- **Not delivered:** the drafted-but-unadded night tests (`job.partial`, target-test pre-check paths, resume 3-run cap, fix-round second pass) and the post-change `npm run test:coverage` re-measure (baseline was 1507 tests, 97.45% lines / 88.65% branches).

All source edits (A, B, C) are in place and type-check; nothing is committed, per the standing rules. Uncommitted paths: `src/agents/test-names.ts`, `src/agents/verifier.ts`, `src/night.ts`, `test/agents/test-names.test.ts`, `test/agents/verifier.test.ts`, `test/night.test.ts`, plus the pre-existing empty `tirion/logs/145-verify-progress.answer.md` (untouched).