The codegen policy (src/policy/codegen-policy.ts) was written for this TypeScript repo. On an npm library patient like request, a Surgeon could weaken the Sonar gate or the tests in ways the policy does not see yet. Close those gaps. Reject, never auto-fix.

1. no-exclusion: also check, on added lines only and per file (use the hunks of that file, not the whole diff):
   - sonar-project.properties and .sonarcloud.properties: any added or changed line that starts with "sonar." is rejected, not only lines with "exclusions".
   - package.json: added lines that set an "exclude", "exclusions", "ignore", "coveragePathIgnorePatterns", "testPathIgnorePatterns" or "skip" key, or that change the "nyc", "jest", "standard" or "eslintConfig" blocks.
   - .nycrc, .nycrc.json, .nycrc.yml, .eslintignore, codecov.yml: any added exclude or ignore entry.
2. no-skipped-tests: add tape and node:test forms: "t.skip(", "test.skip(", "{ skip: true }", "skip: true", "t.todo(", "test.only(", "tape.only(". Also reject when a file under test/ or tests/ is deleted.
3. Keep every existing rule and its output shape. Each rejection names the file and the line.

Tests with fakes only: each new form is rejected with the file named; an ordinary dependency bump in package.json passes; a change to package.json "scripts" that does not touch nyc passes; deleting a tests/ file is rejected; existing tests still pass.

Keep it under 250 lines. Touch only src/policy/codegen-policy.ts and its test.
