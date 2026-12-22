Chat lines can get lost without a trace: createJiraNotifier returns false when a post fails, and src/jira/sync.ts ignores that value. Change src/jira/notify.ts, src/jira/sync.ts and their tests only. Start writing code right away.

1. notify.ts: posts run one at a time, in the order notify was called, on one promise chain per webhook, so bursts do not hit the rate limit and lines never arrive out of order. Slack and Discord do not wait for each other.
2. A post answered with 429 or a 5xx, or that fails or times out, is tried again, at most 3 tries in total. After a 429 wait for the Retry-After header in seconds (Discord also sends retry_after in seconds in a JSON body), capped at 10 seconds; otherwise wait 1 second, then 2. Any other 4xx is not tried again. Take sleep as an option so tests never wait.
3. JiraNotifier.notify still resolves to a boolean and never rejects. Add lastFailures(): string[], which returns and clears short texts such as "Discord post failed with status 429 after 3 tries". Never a URL, a body or a token.
4. sync.ts: after a notify that resolved to false, warn once per distinct text from lastFailures. A failed chat line still never stops the ticket's own work.

Tests: order kept under parallel calls; 429 with a Retry-After header, then success; 429 with a JSON body; 500 three times gives false and one warning; 404 is tried once; Slack down while Discord still gets its line; no URL in any warning. Existing tests pass unchanged, except fakes that need the new method.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
