The night can now merge a job that fixed only part of its failing tests, for example 8 of 10. It logs event job.partial with job set and detail { jobId, note }, where note looks like "fixed 8 of 10 target tests; 2 still fail" plus the names left, right after job.merged. People must see that; a partly fixed job must never read as fully done. Change src/nurse, src/handover, src/jira/sync.ts and their tests only. Start writing code right away.

1. The merged-jobs data the chart builds carries an optional partial text: the note up to the first list of names, "fixed 8 of 10 target tests; 2 still fail". For the same job the last job.partial counts.
2. The Markdown report, the HTML report and the plain chat card (the .txt and the Discord post) show it on the merged line, like "J04 Fix the 10 failing tests in tests/test-https.js (fixed 8 of 10 target tests; 2 still fail)". The card keeps its length limits; the job id and the partial text are never the part that is cut.
3. The timeline shows job.partial with its note.
4. The facts the Nurse agent gets for a merged job include the partial text, and its instructions say to describe such a job as partly fixed, naming both numbers.
5. sync.ts: job.partial adds the comment "Partly fixed: <note>" to the Jira ticket and, through the shared issue chain, to its GitHub issue. It changes no status, label or assignee and posts nothing to chat. Comments keep the 140-character cut.

Tests: one fully fixed and one partly fixed job in each output, no job.partial at all (output unchanged), and the Jira and GitHub comments. Every existing test passes unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
