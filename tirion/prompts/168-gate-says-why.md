When the SonarQube gate fails, the Surgeon's retry only reads "SonarQube quality gate failed", so it cannot know what to fix. In a real night a good fix (2 of 2 target tests) was lost to one reliability issue that nobody named. Change src/agents/gate.ts and test/agents/gate.test.ts only. Start writing code right away.

1. When the gate status is ERROR, before the result is logged and before any restore scan (the restore replaces the analysis), read the new issues: GET /api/issues/search with componentKeys=<project>, resolved=false, inNewCodePeriod=true, ps=50, and branch=<job branch> only in branch mode. Use the same auth header, fetchImpl and baseUrl as checkSonarIssues.
2. The reasons become: one line per failing condition, like "SonarQube gate: new_reliability_rating is 4, must be at most 1", then up to 10 issue lines, like "javascript:S1234 in lib/pool.js line 12: <message>", worst severity first, issues in files that the job changed before others. Messages are cut to 200 characters. Then, when there are more: "and 7 more".
3. When SonarQube returns no issues or the request fails, keep the condition lines and add nothing else; never throw. When there are no failing conditions either, keep today's text. The token never appears in a reason.
4. For comparator LT write "must be at least".

Tests for every point, including the order of calls: issues are read before the restore scan starts. Change existing assertions only where they check the old generic reason of an ERROR gate.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
