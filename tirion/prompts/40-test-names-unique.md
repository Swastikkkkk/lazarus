Prompt 37 compares failing tests by name, but tape assertion names repeat a lot ("should be equal" appears hundreds of times in the request patient). One flaky "should be equal" in the baseline then hides any new "should be equal" failure. Make names unique and compare counts per name. Change only parseFailedTestNames in src/agents/triage.ts, the comparison in src/agents/verifier.ts, and their tests.

1. In parseFailedTestNames, for TAP output remember the most recent comment header line ("# some test name", but not the summary lines "# tests", "# pass", "# fail", "# ok", "# skip", "# todo") and name each failure "<header> > <assertion>". With no header seen yet, keep just the assertion.
2. Keep every occurrence, not a set: return the sorted list with duplicates kept, so "x > should be equal" failing twice appears twice. Still cap at 500.
3. In the Verifier, compare as counts per name: a name is a new failure when it fails more times now than in the baseline. On retry, keep for each name the smaller count of the two runs before comparing. The reason still lists up to 5 new names.
4. Leave the count fallback, the single retry, the done condition and the policy rules as they are.

Tests with fixed TAP strings only: the same assertion under two headers gives two different names; summary lines are not headers; a repeated name in the run more often than in the baseline is a new failure; equal counts pass; retry takes the smaller count.

The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 120 lines of change.
