Prompt 103 fixed SonarQube rule typescript:S8786 ("Simplify this regular expression ... super-linear performance due to backtracking") at lines 500 and 501 of src/agents/triage.ts but missed the same pattern at line 495, in the one-part branch of parseVersionRange: `parts[0].match(/^([<>=!]+)(.+)$/)`. Change it to `/^([<>=!]+)([^<>=!].*)$/`, the same pattern as lines 500 and 501, so the gate passes. Change src/agents/triage.ts and test/agents/triage.test.ts only.

Add a test that a one-part range such as "<=2.5.5" and ">=3.0.0-beta.1" still parses to the same operator and version as before. Search src/ for any other regex with the same `([<>=!]+)(.+)` shape and fix it the same way.

Run the changed tests first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests. No eslint-disable or NOSONAR comments.
