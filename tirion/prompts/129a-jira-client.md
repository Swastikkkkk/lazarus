Jira, step 1 of 3: a small Jira Cloud client with no night wiring yet. Create src/jira/client.ts and test/jira/client.test.ts. Change nothing else. Start writing code right away.

1. createJiraClient({ env, fetch }) reads env JIRA_BASE_URL (like https://example.atlassian.net, trailing slash removed), JIRA_EMAIL, JIRA_API_TOKEN and JIRA_PROJECT_KEY (default "LAZ"). If any of the first three is missing or empty it returns null, so callers can skip Jira entirely. Requests use Basic auth built from email and token, JSON bodies, and a 10-second timeout per request (AbortController). The token and the auth header never appear in any returned value, thrown error or log text.
2. Methods, all against REST API v3:
   - findIssueByLabel(label): POST /rest/api/3/search/jql with jql `project = "<key>" AND labels = "<label>"`, fields ["status","labels"], maxResults 1; returns { key, status, labels } or null.
   - createIssue({ summary, description, labels }): POST /rest/api/3/issue with issuetype name "Task", the summary cut to 250 characters, the description as an Atlassian Document Format doc of plain paragraphs (one paragraph per line of the given text), and the labels; returns the new key.
   - transitionTo(key, statusName): GET /rest/api/3/issue/{key}/transitions, pick the transition whose to.name equals statusName ignoring case, POST it; returns true, or false when no such transition exists (no throw).
   - setLabels(key, labels): PUT /rest/api/3/issue/{key} with fields.labels.
   - addComment(key, text): POST /rest/api/3/issue/{key}/comment with an ADF body, the text cut to 1000 characters.
   - Any non-2xx answer throws an Error whose message has only the method, the path and the status number.
3. Tests with a fake fetch: null when a setting is missing; the Basic header value for a known email and token; each method's URL, method and body; the 250 and 1000 character cuts; transitionTo matching "gate" to a transition named "Gate" and returning false for a missing one; a 401 error message that holds the path and 401 but not the token or the email; the timeout aborts a request that never answers (use a fake fetch that waits on the abort signal and fake timers).

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
