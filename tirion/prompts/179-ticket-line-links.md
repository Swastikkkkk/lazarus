The chat lines can now carry links, but src/jira/sync.ts passes none. Change only src/jira/sync.ts, src/jira/notify.ts and their two test files.

1. notifyCreated(ticket) and mirrorMove(...) call formatLine. Pass url: ticket.issue?.url and ticketUrl: ticketUrl(ticket.key) in both; the function ticketUrl(key) is already there. An empty string is fine, formatLine then shows plain text.
2. When mirrorMove runs for a merge, pass commitUrl. EventAction gets an optional commitSha, filled where the job.merged event is turned into an action from detail.commitSha. The URL is "<patient repo>/commit/<sha>", built only when detail.pushed is true and the patient's GitHub https URL is already available to this file; otherwise pass undefined, because the commit is not public. Add no new environment variable.
3. A new ticket's line should carry its GitHub issue. If notifyCreated runs before linkIssue for that ticket, run it after. When linking fails or no tracker is set, the line is still posted once, with the Jira link.
4. A ticket can also reach Done because an earlier job had already fixed it (the job.already_done event). Then nothing was merged, but formatLine says "merged". Give JiraLineInput an optional alreadyDone?: boolean; with it, a Done line says "already fixed" in place of "merged". Pass it from sync.ts for that event only.
5. In notify.ts replace the regular expression TRAILING_JOB_ID with / \(J\d+\)$/, because the summary is already trimmed and SonarQube flags the two \s*.

Tests: an already_done move reads "already fixed"; a new ticket's line has both links and is posted after the issue exists; it is still posted once when the issue cannot be opened; a move has both links; a merge with pushed true has the commit link and one with pushed false does not.

Run npx vitest run test/jira first, then npm run build, the whole suite with coverage and npx tsc --noEmit. All must pass, no skipped tests.
