Change what formatLine and notify in src/jira/notify.ts produce. Change only src/jira/notify.ts and test/jira/notify.test.ts. src/handover/links.ts exports link(label, url), toSlack(text) and toDiscord(text); import and use them, do not change them.

1. JiraLineInput gets three optional string fields: url (the GitHub issue), ticketUrl (the Jira ticket) and commitUrl.

2. formatLine(kind, input) returns one line of neutral text: `${emoji} ${title} · ${words} · ${key}`
   - title: input.summary on one line, without a trailing job id like " (J06)", cut to 60 characters with "..." when longer, wrapped as link(title, input.url || input.ticketUrl).
   - key: link(input.key, input.ticketUrl).
   - emoji and words come from one table by status, compared without case:
     created (kind): 🆕 "Omega planned it"
     "In Progress": 🔧 "Tirion is on it"
     "Gate": 🔍 "SonarQube is checking"
     "Done": ✅ link("merged", input.commitUrl)
     "Needs a person": 🙋 "needs you"
     "No safe fix": 🛑 "no safe fix, left alone"
     any other status: 🎫 and the status text itself; an empty status leaves the words and one " · " out
   Check the real status names in the STATUS_ constants of src/jira/sync.ts and use those spellings.
   Examples the tests must check:
   - formatLine("created", { key: "KAN-34", summary: "Upgrade uuid safely (J06)", agent: "omega", url: "https://g.h/18", ticketUrl: "https://j.k/KAN-34" }) is "🆕 [Upgrade uuid safely](https://g.h/18) · Omega planned it · [KAN-34](https://j.k/KAN-34)"
   - "Done" with commitUrl "https://g.h/c/1" is "✅ [Upgrade uuid safely](https://g.h/18) · [merged](https://g.h/c/1) · [KAN-34](https://j.k/KAN-34)"
   - with no URL at all: "🔧 Upgrade uuid safely · Tirion is on it · KAN-34"
   Remove cutToLimit and MAX_LINE_LENGTH if nothing uses them any more; the title cut is enough.

3. notify(line) posts { content: toDiscord(line), flags: 4 } to Discord and { text: toSlack(line), unfurl_links: false, unfurl_media: false } to Slack. Retries, chains, timeouts and failure texts do not change.

Update the old tests of formatLine and of the two bodies to the new results. Keep every other test as it is. test/jira/sync.test.ts also checks old lines: change only the expected texts there, nothing else in that file.

Run npx vitest run test/jira first, then npm run build, the whole suite with coverage and npx tsc --noEmit. All must pass, no skipped tests.
