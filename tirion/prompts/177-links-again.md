src/handover/links.ts is wrong. Rewrite that file and test/handover/links.test.ts completely. Change no other file.

Four exported pure functions. Tests must check exactly these results:

link(label: string, url: string | undefined): string
- link("Upgrade uuid", "https://a.b/c") is "[Upgrade uuid](https://a.b/c)"
- link("Fix [x] now", "https://a.b/c") is "[Fix (x) now](https://a.b/c)"
- link("Upgrade uuid", ""), with undefined, with "javascript:alert(1)" and with "ftp://a.b" is "Upgrade uuid"
- a ")" or a space in the url is percent-encoded as %29 and %20, so the link never ends early

toSlack(text: string): string. Slack wants the URL first: <url|label>
- "✅ [Upgrade uuid](https://a.b/c) · merged" is "✅ <https://a.b/c|Upgrade uuid> · merged"
- "[a|b](https://a.b/c)" is "<https://a.b/c|a/b>"
- "[a < b & c](https://a.b/?x=1&y=2)" is "<https://a.b/?x=1&amp;y=2|a &lt; b &amp; c>"
- "1 < 2 & 3 > 2 | ok" is "1 &lt; 2 &amp; 3 &gt; 2 | ok" (a | outside a label stays)
- "**4 fixes** merged" is "*4 fixes* merged"

toDiscord(text: string): string. No escaping at all.
- "✅ [Upgrade uuid](https://a.b/c) · merged" is "✅ [Upgrade uuid](<https://a.b/c>) · merged"
- "1 < 2 & 3" stays "1 < 2 & 3", and "**4 fixes** merged" stays as it is

toPlain(text: string): string. No escaping at all.
- "✅ [Upgrade uuid](https://a.b/c) · merged" is "✅ Upgrade uuid: https://a.b/c · merged"
- "**4 fixes** merged" is "4 fixes merged", and "1 < 2 & 3" stays "1 < 2 & 3"

For all three: two links in one text both turn; "[not a link]" and "[x](ftp://a.b)" stay as they are (Slack still escapes); an empty string stays empty.

Build it with one helper, splitLinks(text), that walks the text with indexOf and returns parts: { kind: "text", text } or { kind: "link", label, url }. Use no regular expression with nested or adjacent repeats, because SonarQube flags slow ones. No commented-out thoughts in the code.

Run npx vitest run test/handover/links.test.ts first, then npm run build, the whole suite with coverage and npx tsc --noEmit. All must pass.
