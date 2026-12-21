Give each Jira ticket a real assignee for the agent working on it. Change src/jira/client.ts, src/jira/sync.ts, src/night.ts and their tests only. Start writing code right away.

1. client.ts: assign(key, accountId) does PUT /rest/api/3/issue/{key}/assignee with { accountId }.
2. sync.ts: export parseAgentAccounts(text) that reads "omega=<id>,tirion=<id>,sonarqube=<id>,human=<id>" (spaces ignored, unknown names and empty ids dropped) into a map from agent name to account id. createJiraSync takes an optional agentAccounts map in its options. Whenever the sync gives a ticket an agent label (when it creates the ticket and each time the agent label changes), it also calls assign with that agent's account id when the map has one. If assign throws, warn once per agent name and keep going; labels and moves still happen.
3. night.ts: pass agentAccounts: parseAgentAccounts(env.JIRA_AGENT_ACCOUNTS ?? "") to createJiraSync.
4. Tests: parseAgentAccounts on a normal string, with spaces, with an unknown name, and empty; the small night from the sync tests with a map assigns omega on create, tirion on job.started, sonarqube on gate.result, omega on merge and human on needs_human; with no map assign is never called; an assign that throws warns once and the move still happens.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
