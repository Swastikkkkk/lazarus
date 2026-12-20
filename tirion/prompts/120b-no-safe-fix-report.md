Part 2 of 2 (part 1, 120a, adds the night state). The night now logs job.no_safe_fix { jobId, reason } when the Surgeon correctly refuses an unsafe change (for example "no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication"), and night.finished carries a noSafeFix count. Show these in the morning report. Change only src/nurse/events.ts, src/nurse/chart.ts, src/nurse/markdown.ts, src/nurse/html.ts, src/handover/summary.ts and their tests. Do not touch src/night.ts or src/agents/ (another prompt changes them at the same time).

1. events.ts: read job.no_safe_fix events into the report model as job-level entries { jobId, title (from job.started), reason }.
2. chart.ts: carry them in MorningModel next to the planner's noSafeFix list.
3. markdown.ts, html.ts and summary.ts: list them under the existing "No safe fix" heading, one line each with the job title and the reason, after the planner's entries. Never list such a job under "Needs you" or "What went wrong", and do not count it as a failure in the opening line. When there are none, keep today's text.
4. Tests with mocks: a log with one job.no_safe_fix shows it under "No safe fix" in markdown, html and the plain summary and not under "Needs you"; a log without one renders exactly as today.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
