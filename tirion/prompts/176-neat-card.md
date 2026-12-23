Make the morning card in Slack and Discord short, with buttons instead of raw URLs. Change only src/handover/card.ts, src/handover/discord.ts, src/cli-report.ts and their tests. src/handover/links.ts already exists: link(), toSlack(), toDiscord() and toPlain() turn neutral "[label](url)" and "**bold**" text into each app's format. Read it first. Start writing code right away.

card.ts
1. buildChatCard keeps returning { subject, text }, and text is now the neutral format. The new card, exactly in this order, with a line left out when it has nothing to say:

☀️ **4 fixes merged on request**
⏱ 6.2 h on shift · 🔌 stopped once, carried on
🛡 Security warnings 8 → 5

✅ [Upgrade uuid safely](commit link)
✅ [Fix 20 failing tests in test-tunnel.js](commit link) · 16 of 20
🙋 Upgrade tape safely
🛑 Tidy up code in helpers.js

- First line: "1 fix merged on X", "N fixes merged on X", and with none "🌧 **No fix merged on X tonight**" in place of the sun line.
- The stop part is there only when restarts is 1 ("stopped once, carried on") or more ("stopped N times, carried on"). With hoursOnShift null the time part is left out.
- The security line is there only when both numbers are known and differ.
- One line per job, no job ids, no headers, no reasons: the report has them. Merged first, then needs a human (🙋), then no safe fix (🛑), each job once, by the same rules buildListItems has today. The title links to commitLink when it is an http URL. A partial merge adds " · 16 of 20" when the partial text has "fixed 16 of 20", else " · partly fixed". A needs-a-human job with no title shows its job id.
- Titles over 60 characters are cut with "...". At most 5 ✅, 3 🙋 and 3 🛑 lines; a longer list ends with "✅ and 4 more" (its own emoji).
- When any 🙋 or 🛑 line is shown, or known findings exist, nothing else is added.
2. Export buildCardButtons(model, options) returning { label, emoji, url }[] in this order, each only when its URL is known: "Watch your night" ▶️, "Report" 📄, "Tickets" 🎫, "See everything" 🔎, "Run" 🧾.
   - options.siteUrl (no trailing slash) gives "Watch your night" = siteUrl + "/comeback/" + model.runStamp, only when at least one fix merged and runStamp is known, and "See everything" = siteUrl + "/proof".
   - options.reportUrl gives Report, options.ticketsUrl gives Tickets, options.runUrl gives Run.
   - Only http and https URLs. At most 5 buttons.
3. Export slackCard(text, buttons): the full Slack webhook payload { text: toSlack(text), unfurl_links: false, unfurl_media: false, blocks: [ section with mrkdwn text, actions with one button element per button { type: "button", text: { type: "plain_text", text: "▶️ Watch your night", emoji: true }, url }, the first one with style "primary" ] }. No actions block without buttons. The section text is at most 2900 characters, cut at a line end.

discord.ts
4. Export cardDiscordMessage(text, buttons): { content: toDiscord(text) cut at a line end to 1990 characters, embeds: [], flags: 4, components: [{ type: 1, components: [{ type: 2, style: 5, label, emoji: { name: "▶️" }, url }] }] }, with components left out when there are no buttons. DiscordMessage gets the optional fields flags and components. In webhook mode the URL gets "&with_components=true" after "?wait=true" when the message has components, and nothing changes otherwise.

cli-report.ts
5. Read LAZARUS_SITE_URL and LAZARUS_TICKETS_URL from env next to the two URLs it reads now (trim, drop trailing slashes, empty means not set).
6. The .txt file next to the report gets toPlain(card text), a blank line and one "label: url" line per button, then the eval line it writes today. The eval line stays in the .txt and the reports but no longer goes to chat.
7. A new file with the same name ending in ".slack" instead of ".txt" gets JSON.stringify(slackCard(...)). List it on stdout like the others.
8. Discord gets cardDiscordMessage(...). The scoring (buildEvalCases) gets toPlain(card text).

Tests: the whole card for a good night, a night with nothing merged, a night with a restart, a partial fix, long lists, long titles, null hours, equal and unknown warnings; the buttons with every URL, with none and with a bad URL; both payloads; the files the CLI writes; the webhook URL with and without components. Update the old card tests to the new layout. Keep summaryDiscordMessage and buildDiscordMessage and their tests as they are.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. All must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop.
