Readable Jira ticket names and a clear description of each agent's part. Create src/jira/titles.ts and test/jira/titles.test.ts, and use them in src/jira/sync.ts (change its tests to match). Start writing code right away.

1. ticketTitle(job: { id, title, concern }): a short readable name, at most 60 characters, by concern:
   - tests: "Get the test suite passing"
   - build: "Make the build pass again"
   - deps: "Upgrade <pkg> safely", where pkg is the package name found in the title after "Update " or "Upgrade " (else "Upgrade an outdated package")
   - security: when the title names a package (like "Update uuid" or "pins uuid"), "Close the <pkg> security advisory"; when it names a file (like "in lib/oauth.js"), "Close a security finding in <file>"; else "Close a security finding"
   - bugs: "Fix a bug flagged in <file>" (else "Fix a flagged bug")
   - smells: "Tidy up code in <file>" (else "Tidy up flagged code")
   The Jira summary is "<ticketTitle> (<id>)".
2. ticketDescription(job, nightId): plain lines:
   "What: <the job's own title>",
   "Done when: <doneCondition>",
   "Who does what:",
   "- Omega plans the job and merges it",
   "- Tirion writes the fix",
   "- SonarQube checks it at the quality gate",
   "- A person steps in only if the crew gets stuck",
   "Night: <nightId>".
3. sync.ts uses ticketTitle for the summary and ticketDescription for the description when it creates a ticket (from planner.plan or from a job event, with concern taken from the plan when known).
4. Tests: each concern rule above with night 6's real titles ("Fix the 34 failing tests", "Update tape to the latest version", "Add an npm overrides entry in package.json that pins uuid to the lowest version that clears the advisories, then install", "Fix 1 SonarQube vulnerability in lib/oauth.js", "Fix 1 SonarQube bug in lib/oauth.js"); every title at most 60 characters; the description lists all four roles.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
