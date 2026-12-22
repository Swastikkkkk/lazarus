Two small text fixes in src/jira/titles.ts and test/jira/titles.test.ts only. Start writing code right away.

1. ticketDescription: put an empty line before the "Night: <id>" line, so GitHub's Markdown shows it as its own paragraph and not as part of the "Who does what" list (on issue #2 it rendered inside the last bullet). Jira shows the same text, so keep everything else the same.
2. guessConcern: also treat "advisories" (plural) as security, so "Add an npm overrides entry in package.json that pins uuid to the lowest version that clears the advisories, then install" with no concern gives "Close the uuid security advisory".
3. Tests: the description has an empty line right before the Night line; the uuid title above gives "Close the uuid security advisory (J02)" as its summary; the existing titles tests pass unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
