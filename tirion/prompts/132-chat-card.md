Replace the long chat summary with a short card that is easy to scan. Create src/handover/card.ts and test/handover/card.test.ts, and in src/cli-report.ts use buildChatCard instead of buildPlainSummary (same { subject, text } result, same .txt file, same Discord message via summaryDiscordMessage). Do not change src/handover/summary.ts. Start writing code right away.

1. buildChatCard(model: MorningModel, options: { reportUrl?, runUrl? } = {}) returns { subject, text }. subject is unchanged in meaning: "Lazarus night report: <n> fix(es) merged on <patient>".
2. text, line by line, with emojis (this is a chat card), no em dashes:
   - "🫀 Lazarus night on <patientName>"
   - "⏱ <hours one decimal> h on shift · 🔁 <restarts> handover" (handovers when not 1; "unknown" hours when null)
   - "✅ <merged> merged · 🛑 <no safe fix> no safe fix · 🙋 <need you> need you"
   - "🩺 Warnings <before> → <after>" from the vitals row labelled "npm audit findings" when it has both sides; left out otherwise.
   - an empty line, then up to three short lists, each only when it has items: "✅ Merged" with "• <jobId> <title>" per merged treatment; "🙋 Needs you" with "• <jobId> <reason>" per job that needs a human (one line per job: its last complication of kind "needs a human", reason cut to its first line, absolute paths shortened to their last two parts, text like "J07 needs a human after 2 attempts:" removed from the start, cut at 90 characters with "..."); "🛑 No safe fix" with "• <jobId> <title>" per jobNoSafeFix entry. Titles cut at 70 characters with "...". A job appears in one list only.
   - each list shows at most 4 items, then "+<n> more"; never "+1 more" (show the item instead).
   - an empty line, then "📄 Report: <reportUrl>" and "🔗 Run: <runUrl>" when given.
   - the whole text stays under 1900 characters; if longer, drop list items from the end of the longest list first.
3. Tests from a night 6 shaped model (J02 and J06 merged, J01 J03 J07 needing a human with multi-line reasons holding /home/runner/... paths, J04 and J05 no safe fix, 6.2 hours, 1 restart, audit 24 → 21): exact first four lines, each job in exactly one list, no "/home/runner" in the text, no "+1 more", under 1900 characters; 6 merges show 4 and "+2 more"; 5 merges show all 5; a model with nothing merged and no vitals leaves out the Merged list and the warnings line; cli-report writes the card text to the .txt file.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
