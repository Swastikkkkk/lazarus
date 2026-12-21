When a night's log has no planner.plan (older nights, or a resumed leg), every ticket is named "Fix a flagged issue" even though job.started carries the job's real title, like "Update tape to the latest version". Change src/jira/titles.ts and test/jira/titles.test.ts only. Start writing code right away.

1. Add guessConcern(title, doneCondition?): "deps" when the title starts with Update or Upgrade, or the done condition mentions "npm outdated"; "security" when either mentions npm audit, advisory, CVE or vulnerab; "tests" when either mentions failing test or test suite; "build" when either mentions build or compile; "bugs" for bug; "smells" for smell, tidy, refactor or code in a file; else "".
2. ticketTitle, ticketSummary and ticketDescription use guessConcern(job.title, job.doneCondition) whenever job.concern is empty. A known concern always wins.
3. Tests: "Update tape to the latest version" with no concern gives "Upgrade tape safely"; a done condition "npm audit reports no advisories for braces" with no concern gives "Close the braces security advisory"; "Fix the 34 failing tests" with no concern gives "Get the test suite passing"; a title with no clue still gives "Fix a flagged issue"; a known concern is never overridden.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
