Done. Everything passes.

**What changed** (only `src/agents/surgeon.ts` and `test/agents/surgeon.test.ts`, per the task; no commit — the workflow commits):

- **Wrap-around rotation** in `executeTirionStep`: the loop now starts at `startIndex`, walks the list circularly, and stops after `models.length` entries, so every try can visit each model once. The "is there a next model" check in the quick-failure and throttle branches is now `hasNextModel(...)`: an entry this try has not walked to yet and that is not stalled. Stalled entries are skipped on the way around; when every model stalled, the old behaviour stands (start at top, try them all, next = "not the last entry").
- **jsonl names** keep the model's list position (`-m1`, `-m2`, …) regardless of visit order.
- **Loop body indentation fixed** (it sat at the `for` statement's level), and a first try on a fresh list walks 0…n−1 exactly as before.
- **Four new tests** in "retry model rotation": retry starts at the last model, quick-fails there, and the wrap reaches the first model (also checks `-m3`/`-m1` jsonl names and the saved last-model); all three models quick-fail and each is asked exactly once (order c→a→b, last failure returned); a stalled model is skipped on the way around; the throttle branch wraps too. Every existing test passes unchanged.

**Verification:**
- `npx vitest run test/agents/surgeon.test.ts`: 178/178 passed first.
- `npx tsc --noEmit`: clean.
- Full suite: **1536 tests, 44 files, all passed, none skipped** (exit 0).
- Coverage (`npm run test:coverage`, exit 0): overall **97.46% lines / 88.75% branches** (above the 97.4 / 88.4 floors); `surgeon.ts` **99.37% lines / 90.3% branches**, with no new uncovered lines — every branch of the new code is exercised.

The third uncommitted path is `tirion/logs/153-model-wraparound.answer.md`, a Tirion workflow log I did not create or touch.