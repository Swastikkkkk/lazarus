Make the Slack and Discord ticket lines short and clickable. Today a line reads "🎫 KAN-34 Upgrade uuid safely (J06) → In Progress · Tirion" and carries no link. Change only src/jira/notify.ts, src/jira/sync.ts, a new file src/handover/links.ts and their tests (test/jira/notify.test.ts, test/jira/sync.test.ts, new test/handover/links.test.ts). Start writing code right away.

src/handover/links.ts (pure functions)
1. Text is written once with neutral links "[label](https://...)" and neutral bold "**bold**". Three exported functions turn it into what each place shows:
   - toSlack(text): a link becomes "<https://...|label>", "**x**" becomes "*x*". In all other text and in labels, "&", "<" and ">" become "&amp;", "&lt;" and "&gt;", as Slack asks. A "|" in a label becomes "/".
   - toDiscord(text): a link becomes "[label](<https://...>)", so Discord shows no preview. Bold stays.
   - toPlain(text): a link becomes "label: https://...", "**x**" becomes "x".
2. Export link(label, url): returns "[label](url)" when url is a non-empty http or https URL, else just the label. "[" and "]" in the label become "(" and ")". Only http and https URLs are ever treated as links.
Write the scanner with indexOf or one simple regex that cannot backtrack badly (SonarQube flags slow regexes).

src/jira/notify.ts
3. JiraLineInput gets optional url?: string (the GitHub issue, public), ticketUrl?: string (the Jira ticket) and commitUrl?: string.
4. formatLine returns the neutral text. The title is the summary without a trailing " (J06)" job id, cut to 60 characters with "..." when longer, and it links to url, or to ticketUrl when there is no url. The end of the line is " · " and the key linked to ticketUrl. The middle says what happens in a few words. Exactly:
   - created: "🆕 [Upgrade uuid safely](url) · Omega planned it · [KAN-34](ticketUrl)"
   - moved to In Progress: "🔧 ... · Tirion is on it · ..."
   - moved to Gate: "🔍 ... · SonarQube is checking · ..."
   - moved to Done: "✅ ... · merged · ..." and when commitUrl is given, the word merged links to it
   - moved to Needs a person: "🙋 ... · needs you · ..."
   - moved to No safe fix: "🛑 ... · no safe fix, left alone · ..."
   - any other status: "🎫 ... · <status> · ..."
   Compare the status without case. Use the same status names sync.ts already uses (its STATUS_ constants); do not rename a Jira status. The 200 character limit now counts only what a reader sees, not the URLs, and a link is never cut in half.
5. notify(line) sends toDiscord(line) to Discord with "flags": 4 in the body (no link previews) and toSlack(line) to Slack with "unfurl_links": false and "unfurl_media": false. The retries, chains and failure texts stay as they are.

src/jira/sync.ts
6. notifyCreated and mirrorMove pass url from ticket.issue?.url, ticketUrl from the existing ticketUrl(key), and commitUrl. For commitUrl: when the event is a merge with a commit sha and the patient's GitHub repo URL is already known in this file, build "<repo>/commit/<sha>"; if it is not known here, leave commitUrl out and do not add new settings.
7. If the chat line for a new ticket is posted before its GitHub issue is linked, post it after, so the line can carry the issue link. A failed issue link must still post the line, with the Jira link.

Tests: every line kind with and without URLs, a long title, a title with [ ] < > & |, the partly missing URLs, both webhook bodies, the order in point 7. Update the old tests that assert the old wording; keep everything else they check.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. All must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop.
