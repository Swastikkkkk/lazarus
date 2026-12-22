Everything is verified. The one remaining uncovered branch at line 1179 (`rawErrors.get(group.file) ?? []`) is pre-existing defensive code I didn't change — it was uncovered before this work too, and triage.ts branch coverage actually rose (89.79% → 89.98%).

**Done.** Both fixes are in, only in the four allowed files:

**What changed**
1. `src/jira/issues.ts`
   - `LABEL_COLOR` is now `"0e8a16"` — GitHub's label API rejects the leading `#` with a 422, which used to be taken for "already exists", so the label was never made.
   - `ensureLabel` now treats a 422 as "already exists" only when the JSON body carries an `errors` entry with code `already_exists` (new `labelAlreadyExists` helper). Any other 422, or a body that does not parse, is a failure like a 500: the promise is forgotten so the next call retries, and the caller goes on with the issue call. The thrown message carries only method/path/status — never the body.
2. `src/agents/triage.ts` — `parseFailedTestGroups`: when `actual:` holds a YAML block indicator (`|-`, `|`, `>`, `>-`, with optional indent digit, via `TAP_BLOCK_SCALAR`), the error is now the first non-empty deeper-indented line of the block (e.g. `{ [Error: certificate has expired] code: 'CERT_HAS_EXPIRED' }`) instead of `|-`; an empty block yields no error. Normal one-line values are unchanged.

**Tests** (6 new, none skipped): exact request body `{"name":"night-job","color":"0e8a16"}`; 422 `already_exists` remembered (no retry); 422 `invalid` forgotten and retried; unparseable 422 body retried; five structural 422 bodies that are not "already exists"; `|-` block (with a blank line and a second content line), `>-` folded block, empty block (`|-`, `>`, bare `actual:`).

**Verification** — changed tests first, then everything:
- `npm run build`, `npm test`, `npm run test:coverage`, `npx tsc --noEmit`: all pass
- Suite: **1538 tests, 44 files, 0 failed, 0 skipped**
- Coverage: **97.48% lines / 88.78% branches** overall (above the 97.4/88.4 floor)
- Touched files: `src/jira/issues.ts` 100% lines, 86.66% branches (uncovered branches are pre-existing `?? process.env` / `?? fetch` / guard fallbacks, none in new code); `src/agents/triage.ts` 98.25% lines, 89.98% branches — every branch of the new code is covered.

No commit made, per the workflow rules.