Finish prompt 152: the report shows partly fixed jobs, but its tests and the Jira part are missing. Change src/jira/sync.ts and tests under test/jira, test/nurse and test/handover only. Start writing code right away.

1. sync.ts: event job.partial (detail { jobId, note }) adds the comment "Partly fixed: <note>" to the Jira ticket and, through the shared issue chain, to its GitHub issue. It changes no status, label or assignee and posts nothing to chat. Comments keep the 140-character cut. A closed issue still gets the comment.
2. Tests for what prompt 152 added: one fully and one partly fixed job in the Markdown report, the HTML report, the chat card, the timeline and the Nurse agent's facts; the last job.partial of a job counts; a note without a list of names; a job.partial without a note; a long title is cut while the id and the partial text stay whole.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
