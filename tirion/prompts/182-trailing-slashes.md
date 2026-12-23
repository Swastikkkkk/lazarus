SonarQube flags four regular expressions that strip trailing slashes with /\/+$/ as slow (S8786): src/handover/card.ts lines 280 and 339, src/cli-report.ts line 33, src/jira/sync.ts line 352. Change only these files, src/handover/links.ts and the test file test/handover/links.test.ts.

Add one exported function to src/handover/links.ts: trimTrailingSlashes(url: string): string. It walks back from the end with a while loop and returns url without its trailing "/" characters; no regular expression. Use it in the four places. Behaviour stays the same.

Tests: "https://a.b" stays, "https://a.b/" and "https://a.b///" become "https://a.b", "" stays "", "///" becomes "".

Run npx vitest run test/handover test/jira first, then npm run build, the whole suite with coverage and npx tsc --noEmit. All must pass.
