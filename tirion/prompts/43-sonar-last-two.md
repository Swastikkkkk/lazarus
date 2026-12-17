The Lazarus CI quality gate still fails on new reliability. Two issues are left. Fix exactly these, change nothing else. Touch only src/agents/triage.ts, src/agents/gate.ts and their tests.

1. typescript:S8786 in parseFailedTestNames (src/agents/triage.ts): the mocha regex /^\d+\)\s+(.+)$/ backtracks. Replace it with plain string work: find the first ")" after leading digits, check everything before it is digits and the next character is whitespace, then take the rest trimmed. Same results for the existing tests.
2. typescript:S3923 in runRestoreScan (src/agents/gate.ts): ...(analysisId ? {} : {}) has the same value on both sides. This is a real bug: the restore scan reads the main branch status instead of the analysis it just sent. Pass { analysisId } when there is one, else {}. Add one test that the restore poll queries project_status?analysisId=<id> when the restore report-task.txt gives a ceTaskId.

No NOSONAR, suppression or exclusion. The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 60 lines of change.
