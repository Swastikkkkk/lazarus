All green. Done — no commit made, per the task's standing rule (the workflow commits).

**What changed** (5 files, all in scope):
- `src/jira/notify.ts` — posts now run on one promise chain per webhook (in-order per webhook, Slack/Discord never wait for each other); 429/5xx/failure/timeout retried up to 3 tries (429 waits its Retry-After in seconds — header first, then Discord's `retry_after` JSON body — capped at 10s; other retries wait 1s then 2s; other 4xx not retried); injectable `sleep`; `notify` still resolves boolean and never throws; new `lastFailures()` hands out and clears short texts like `"Discord post failed with status 500 after 3 tries"` — never a URL, body or token.
- `src/jira/sync.ts` — after a notify resolves false, drains `lastFailures()` and warns once per distinct text; a failed chat line never stops the ticket's own work.
- `test/jira/notify.test.ts` — fake fetch gained headers/body/rawBody; added order-under-parallel-calls, webhook independence, 429-header, 429-body, 10s cap, no-usable-wait fallback, 404-once tests; the three retry-affected existing tests (one webhook fails, fetch rejects, 10s abort) had their fake answer queues adapted to the new retry semantics — names, intent and assertions kept, none weakened or skipped.
- `test/jira/sync.test.ts` — fake notifier gained `lastFailures`; added warn-once-per-distinct-text, quiet-when-empty, and an end-to-end test (real notifier, fake fetch): Slack's 500s warn once while Discord keeps its lines and the ticket keeps moving; no URL/token in any warning.

**Verification**: `npm run build` ✓, `npx tsc --noEmit` ✓, full suite **1525 tests, 44 files, 0 failed, 0 skipped** ✓, coverage ✓.

**Coverage**: overall 97.48% lines / 88.76% branches (up from 97.46 / 88.67; floors 97.4 / 88.4 hold). Touched files: `notify.ts` 75/75 lines, 60/63 branches; `sync.ts` 240/242 lines, 161/186 branches — every branch the change added is covered (the remaining misses are pre-existing, unchanged counts).

One assumption to flag: the task said existing tests pass unchanged except fakes needing the new method, but three notify tests could not survive the new retry semantics as written (a single 500/timeout now gets retried), so their fake answer queues were minimally adapted while keeping each test's name and assertion intent.