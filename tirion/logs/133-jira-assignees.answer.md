Done. All checks pass and only the intended files changed.

**What changed**
- `src/jira/client.ts` — added `assign(key, accountId)`: `PUT /rest/api/3/issue/{key}/assignee` with `{ accountId }`.
- `src/jira/sync.ts` — exported `parseAgentAccounts(text)` (reads `omega=<id>,tirion=<id>,sonarqube=<id>,human=<id>`, ignores spaces, drops unknown names/empty ids); `createJiraSync` takes an optional `agentAccounts` map and calls `assign` when it creates a ticket and each time the agent label changes; a failing assign warns once per agent name and never blocks labels or moves.
- `src/night.ts` — passes `agentAccounts: parseAgentAccounts(env.JIRA_AGENT_ACCOUNTS ?? "")`.
- Tests — `parseAgentAccounts` (normal, spaces, unknown, empty), the small night with a map (omega on create, tirion on job.started, sonarqube on the Gate event, omega on merge, human on needs_human), no map → assign never called, and assign throwing → warns once while the move still happens; plus a client `assign` test and a night wiring test.

**Verification** (all green, no skips)
- `npx tsc --noEmit` — clean
- `npm run build` — clean
- `npm run test:coverage` — **1353 passed, 0 failed, 0 skipped** (38 files); overall **96.78%** lines (threshold 80%)

**Coverage of touched files** (lines / branches / funcs / stmts)
- `src/jira/client.ts` — 100 / 81.81 / 100 / 100
- `src/jira/sync.ts` — 93.86 / 81.81 / 100 / 99.29
- `src/night.ts` — 92.45 / 81.3 / 94.11 / 92.4

Nothing left and nothing failing. Per the standing rules I did not commit or push (the workflow commits); the only untracked path is the workflow's own `tirion/logs/…answer.md`, which is out of scope.