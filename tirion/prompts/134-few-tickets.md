Keep the Jira board small: a few tickets per night, each with its chat line and GitHub issue. Change src/jira/sync.ts, src/night.ts and their tests only. Start writing code right away.

1. sync.ts: createJiraSync takes an optional maxTickets option (default 4). It creates at most maxTickets tickets per night. Once the cap is reached, events for jobs that have no ticket are ignored (no create, no warn). Jobs that already have a ticket keep moving as before. A ticket found again by its label (a resumed night) counts toward the cap.
2. night.ts: the planner.plan event lists only the jobs the night will try, plan.jobs.slice(0, NIGHT_MAX_JOBS). Pass maxTickets from env JIRA_MAX_TICKETS (a whole number from 1 to 20, default 4; anything else uses 4).
3. Tidy comments: keep the summary from ticketSummary in src/jira/titles.ts as it is. Jira comments are cut to 140 characters (first line only, paths shortened as before). The chat lines and GitHub issue comments the sync already sends use the same cut text.
4. Tests: a plan of 8 jobs with maxTickets 3 creates 3 tickets and events for the other jobs make no calls; a resumed night that finds 3 existing tickets creates none; planner.plan lists 3 jobs when NIGHT_MAX_JOBS is 3; JIRA_MAX_TICKETS "abc" and "0" fall back to 4; a 500-character reason gives a comment of at most 140 characters.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
