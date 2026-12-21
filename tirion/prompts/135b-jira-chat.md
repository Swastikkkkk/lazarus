Every Jira ticket move posts one short line to Slack and Discord. Create src/jira/notify.ts and test/jira/notify.test.ts, and call it from src/jira/sync.ts (update its tests). Start writing code right away.

1. createJiraNotifier({ env, fetch }): returns null unless env JIRA_CHAT_UPDATES is "1" and at least one of DISCORD_WEBHOOK_URL or SLACK_WEBHOOK_URL is set. notify(line) POSTs { content: line } to the Discord webhook and { text: line } to the Slack webhook, each with a 10-second timeout; errors are caught and returned as false, never thrown; webhook URLs never appear in any error or log text.
2. Line format (emojis allowed, one line, at most 200 characters): "🎫 <key> <summary> → <status> · <agent display name>", where agent display names are Omega, Tirion, SonarQube, and "a person" for human. A new ticket gives "🆕 <key> <summary> · planned by Omega".
3. sync.ts: createJiraSync takes an optional notifier; after a ticket is created and after each successful move to a new status (not when it is already in that status), it calls notifier.notify with the line. No notifier, no calls.
4. Tests: null without the flag or without webhooks; both webhooks get the right body; a failing webhook returns false and does not throw; the URL is not in any message; the sync sends one line per creation and per real move and none for a repeat move to the same status.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
