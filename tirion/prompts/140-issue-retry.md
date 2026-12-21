In the live 6-hour night, KAN-18 (J01) got its Jira ticket but never its GitHub issue, while the other three tickets did. linkIssue in src/jira/sync.ts runs only once, inside ensureTicket, so a single failed GitHub call leaves the ticket with no issue for the rest of the night. Change src/jira/sync.ts and test/jira/sync.test.ts only. Start writing code right away.

1. When a job's ticket is known but has no linked issue, every later event for that job tries linkIssue again before its own work, at most 3 tries per ticket in total. Each failure warns once with the method, path and status, never a token.
2. Opening issues goes one at a time across all jobs (one shared promise chain for issue creation), so parallel job chains never open issues at the same moment.
3. A move that happens after the issue is finally linked is mirrored to the issue as usual; earlier moves are not replayed.
4. Tests: openIssue fails on the create and succeeds on the next event, giving one issue, one remote link and one Jira comment; three failures stop the tries and warn; two jobs created together never call openIssue at the same time; the existing sync tests pass unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
