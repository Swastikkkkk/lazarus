Jira, step 2 of 3: turn night log events into Jira tickets. Create src/jira/sync.ts and test/jira/sync.test.ts, using the client in src/jira/client.ts. Change nothing else. Start writing code right away.

1. createJiraSync(client, { warn }) returns { onEvent(event) } where event is the LogEvent shape from src/log/jsonl-logger.ts ({ agent, event, job?, detail? }). onEvent never throws: every Jira error is caught and passed to warn(message) with the error message only. Events whose name starts with "jira." are ignored. Calls for one ticket run in order (one promise chain per job), and onEvent returns that promise so tests can await it.
2. The night id comes from the "night.started" event's detail.runId (like "night-50683476196"); keep it in memory. Before it is known, job events are ignored. Each ticket carries three labels: "lazarus", the agent label, and "lz-<nightId>-<jobId>" (lowercase, characters other than a-z 0-9 - replaced by -), used to find the ticket again so a resumed night never makes a duplicate.
3. Agents and statuses:
   - "planner.plan" with detail.jobs = [{ id, title, concern, doneCondition }]: for each job with no ticket yet, create one: summary "[<id>] <title>", description lines "Concern: <concern>", "Done when: <doneCondition>", "Night: <nightId>", agent label "agent-omega", left in its first status (To Do, which the board shows as Planned).
   - "job.started" or "surgeon.started": move to "In Progress", agent label "agent-tirion".
   - "tests.result" or "gate.result": move to "Gate", agent label "agent-sonarqube".
   - "job.merged" or "job.already_done": move to "Done", agent label "agent-omega", comment "Merged: <commitSha first 7 characters>" (or "Already done" for job.already_done).
   - "job.no_safe_fix": move to "No safe fix", agent label "agent-omega", comment with detail.reason.
   - "job.needs_human": move to "Needs a person", agent label "agent-human", comment with the first line of the first entry of detail.reasons.
   - "job.rejected": comment "Attempt rejected at <detail.stage>: <first line of first reason>", no move.
   - Changing the agent label replaces the old agent-* label and keeps the other labels.
   - When transitionTo returns false (the board has no such status), add a comment "Status: <name>" instead and warn once per status name.
   - Comments are cut to their first line and to 300 characters, with absolute paths shortened to their last two parts.
   - A job event for a job with no ticket (the plan event was missed) creates the ticket first from detail.title when present, else "[<id>] Lazarus job".
4. Tests with a fake client that records calls: a whole small night (night.started, planner.plan with 2 jobs, J01 started, tests.result, gate.result, merged; J02 started, rejected, started, needs_human) gives the exact create, transition, label and comment calls in order; a replay of the same events after a restart finds the existing tickets and creates none; a missing "Gate" status gives one comment and one warn; a client that throws gives a warn and no throw; jira.* events are ignored; events before night.started are ignored.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
