Make the chat bot's own replies short and easy to scan. Change src/bot/commands.ts and test/bot/commands.test.ts only (do not touch the report text, which comes from the morning report). Start writing code right away.

1. status, running: "🌙 Night shift on: started <N> min ago\n<run link>". Finished: "☀️ Last night: <outcome> <N> h ago\n<run link>" where outcome is "done" for success, "stopped" for cancelled, "failed" for failure, else the conclusion. Never show the raw run id in the text. No run: "No night has run yet."
2. goodnight: "🌙 Good night. <hours> h shift starting." Already running: "🌙 A night is already on." Bad hours: "Pick 1 to 7 hours."
3. wakeup: "☀️ Waking the crew. Logs and report still get saved." None running: "No night is running."
4. Owner check: "🔒 Only the night's owner can start or stop a night."
5. GitHub error: "⚠️ GitHub didn't answer. Try again in a minute."
6. Unknown command: "Commands: status, report, goodnight [1-7], wakeup".
7. report: unchanged.
8. Update the tests to these exact texts, and add one that no reply except report has the run id in its text.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
