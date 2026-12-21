Wire Jira into the night. Change src/night.ts and its tests only. Use logger.addListener and logger.flushListeners (src/log/jsonl-logger.ts), createJiraClient (src/jira/client.ts) and createJiraSync (src/jira/sync.ts). Start writing code right away.

1. In planOnce, right after a plan is made or loaded, log { agent: "planner", event: "planner.plan", detail: { jobs: plan.jobs.map(({ id, title, concern, doneCondition }) => ({ id, title, concern, doneCondition })) } }.
2. Before night.started is logged: if createJiraClient({ env: the night's env, fetch: globalThis.fetch }) returns a client, add createJiraSync(client, { warn }) .onEvent as a logger listener, where warn logs { agent: "jira", event: "jira.warn", detail: { message } }. No Jira settings: nothing changes.
3. Before the night returns, on every exit path, await logger.flushListeners() raced against a 30-second timer.
4. Tests: planner.plan is logged on a fresh night and on a resumed one; a night with JIRA_BASE_URL, JIRA_EMAIL and JIRA_API_TOKEN in env and a fake fetch creates one issue per planned job (POST /rest/api/3/issue); a night with no Jira env makes no Jira request and logs no jira.* event.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
