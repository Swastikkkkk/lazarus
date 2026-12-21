Link each Jira ticket to a GitHub issue that explains the job, both ways. Create src/jira/issues.ts and test/jira/issues.test.ts. Change only these new files; the wiring into the sync comes in a later step. Start writing code right away.

1. createIssueTracker({ env, fetch }): returns null unless env LAZARUS_ISSUES_REPO ("owner/name") and GITHUB_TOKEN are set. Methods over the GitHub REST API (Bearer token, never shown in errors): openIssue({ title, body, labels }) returns { number, url }; comment(number, text); close(number, text) comments then sets state closed with state_reason "completed"; label(number, name). Non-2xx throws an Error with only the method, path and status.
2. Also findIssueByMarker(marker): searches GET /repos/{repo}/issues?labels=night-job&state=all&per_page=100 for an issue whose title or body contains marker, returns { number, url } or null.
3. Tests with a fake fetch: no repo or no token gives null; openIssue, comment, close (comment then state closed) and label send the right method, path and body; findIssueByMarker finds by body and returns null when absent; a 403 error message has the path and 403 but not the token.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
