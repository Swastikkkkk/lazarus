The Lazarus CI quality gate fails on new reliability (rating D). SonarQube Cloud reports 6 issues in the failing-test name parsing from prompts 37 and 40. Fix exactly these, change nothing else. Touch only src/agents/triage.ts, src/agents/verifier.ts and their tests if a test needs a tweak.

typescript:S8786, regex with super-linear backtracking, in parseFailedTestNames in src/agents/triage.ts:
- /^not\s+ok\s+\d+\s*(?:-\s*)?(.+)$/i
- /^(?:FAIL|\s*[×✕])\s+(.+)$/
- /^\s*\d+\)\s+(.+)$/
Rewrite each without overlapping quantifiers: trim the line first, match a fixed prefix with a short anchored regex or startsWith, then take the rest with slice and trim. Keep the exact same results for the existing tests.

typescript:S2871, sort without a compare function:
- names.sort() in parseFailedTestNames (triage.ts)
- failedNames.sort() in runVerification (verifier.ts)
- .sort() at the end of readBaselineFailedNames (verifier.ts)
Use .sort((a, b) => a.localeCompare(b)).

Do not add any NOSONAR, suppression or exclusion. The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 60 lines of change.
