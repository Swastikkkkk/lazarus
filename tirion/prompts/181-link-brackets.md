A small bug in splitLinks in src/handover/links.ts. Change only that file and test/handover/links.test.ts.

The end of the URL is searched from just after "[", so a ")" inside the label is taken for it. "[Add a test (line 23)](https://a.b/c)" is then not seen as a link. Search the closing ")" from after "](" instead.

Tests that must pass:
- toSlack("✅ [Add a test (line 23)](https://a.b/c) · ok") is "✅ <https://a.b/c|Add a test (line 23)> · ok"
- toDiscord of the same text is "✅ [Add a test (line 23)](<https://a.b/c>) · ok"
- toPlain of the same text is "✅ Add a test (line 23): https://a.b/c · ok"
- toDiscord("(see [a](https://a.b/c)) and [b (x)](https://a.b/d)") is "(see [a](<https://a.b/c>)) and [b (x)](<https://a.b/d>)"

Run npx vitest run test/handover first, then npm run build, the whole suite with coverage and npx tsc --noEmit. All must pass.
