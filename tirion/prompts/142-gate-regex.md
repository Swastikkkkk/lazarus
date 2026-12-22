SonarQube's quality gate on main is red: new_reliability_rating is 3. Clear exactly these findings without changing what the code does for any input. Start writing code right away.

typescript:S8786 (regular expression with super-linear backtracking):
- src/night.ts:266 and src/jira/client.ts:116: `.replace(/\/+$/, "")` on JIRA_BASE_URL
- src/jira/titles.ts:43 and :49: `.replace(/[.,;:]+$/, "")`
- src/agents/planner.ts:280: `/<\s*=?\s*(\d+)/`
- src/agents/verifier.ts:841: `.split(/,|\s+and\b|\band\s+/)`
typescript:S6959: src/bot/github.ts:131, reduce() without an initial value.
typescript:S7773: src/night.ts:1018 and :1019, parseInt should be Number.parseInt.

1. Add one small helper file, src/text.ts, with trimTrailing(text: string, characters: string): string, a plain loop from the end with no regular expression. Use it for the four trailing-character cases.
2. For planner.ts and verifier.ts write an equivalent that cannot backtrack (plain string code, or a pattern with no two adjacent quantifiers that match the same characters). The verifier split must still give the same names for "a, b", "a and b", "a, b, and c" and "a", and must not cut a package name such as "android-x" or "command-line-args".
3. In github.ts keep the early return for an empty list and give reduce an initial value.
4. Tests: test/text.test.ts for the helper (nothing to trim, some, all, empty string); cases for the verifier and planner parsing above if they are not covered yet. Existing tests pass unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
