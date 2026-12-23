The morning card works. Make its job lines short, true and clickable. Change only src/handover/card.ts, src/nurse/chart.ts, src/cli-report.ts and their test files. src/handover/links.ts and discord.ts stay as they are.

1. New exported function plainTitle(title: string, done: boolean): string in card.ts. "<file>" is the last part of the path. Exact results:
   | title | done = true | done = false |
   | Fix the 10 failing tests in tests/test-https.js | 10 failing tests fixed in test-https.js | 10 failing tests in test-https.js |
   | Fix the 1 failing test in tests/test-a.js | 1 failing test fixed in test-a.js | 1 failing test in test-a.js |
   | Update uuid to the latest version | uuid updated | uuid is out of date |
   | Upgrade karma to 6.4.4 in package.json, which clears braces | karma upgraded | karma needs an upgrade |
   | Add tests for 12 untested lines in request.js (lines 269 to 604) | tests added for request.js | request.js needs tests |
   | Add a test for 1 untested line in lib/auth.js (line 23) | tests added for auth.js | auth.js needs tests |
   | Fix 1 SonarQube vulnerability in lib/helpers.js | weak spot closed in helpers.js | weak spot in helpers.js |
   | Fix 2 SonarQube bugs in lib/oauth.js | bug fixed in oauth.js | bug in oauth.js |
   | Fix 3 SonarQube code smells in lib/auth.js | auth.js tidied up | auth.js is untidy |
   | Remove or replace the devDependency coveralls, which pulls in form-data | coveralls removed | coveralls is unsafe |
   Any other title comes back unchanged. Use simple anchored patterns without nested repeats (SonarQube flags slow ones), in a small table, not a long if chain.
2. The card lines use it: done = true on ✅ lines, false on 🙋 and 🛑 lines. A 🛑 line ends with " · no safe fix". The 60 character cut stays.
3. Every job line links to its page. buildChatCard gets options.siteUrl; with it and a known model.runStamp the title links to siteUrl + "/nights/" + runStamp + "/" + jobId. Without them a ✅ line links to its commitLink when that is http, as today, and the others stay plain. "✅ and 9 more" links to siteUrl + "/nights/" + runStamp + "#fixes" when known. cli-report.ts passes siteUrl.
4. Show at most 3 ✅ lines, then "✅ and N more". Put failing tests and upgrades before added tests, else keep the order.
5. A job can need a human while another fix already brought its tests back. In chart.ts give MorningModel an optional stillFailingFiles?: string[], filled from the last triage.vitals event of the night (detail.tests.failedGroups[].file) only when that event comes after the last job. In the card a 🙋 job titled "Fix the N failing tests in <path>" is left out when stillFailingFiles is known and does not contain <path>. The reports do not change.

Tests: every row of the table, both ways; the links with and without a site; the order and the limit; a cured test job left out, one still failing kept, and nothing left out when stillFailingFiles is unknown.

Run the changed tests first, then npm run build, the whole suite with coverage and npx tsc --noEmit. All must pass, no skipped tests.
