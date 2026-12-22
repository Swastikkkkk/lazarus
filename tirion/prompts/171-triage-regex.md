Two regular expressions in src/agents/triage.ts backtrack super-linearly (SonarQube S8786) and would turn the quality gate red. Change src/agents/triage.ts and test/agents/triage.test.ts only. Start writing code right away; this is a small change. The results must stay the same for every input.

1. STACK_PATH_TOKEN, near line 1067, used by testFileInBlock. Replace it with a small function that walks the line once: split it at the characters the pattern excludes (whitespace, ( ) [ ] { } , : ; ' ") and keep the parts that contain "/" or "\\". No regular expression with two quantifiers next to each other.
2. The pattern /^\s*actual:\s*(.*)$/, near line 1155. Use plain string code: trimStart, startsWith("actual:"), slice, trim. A line without "actual:" at its start is still ignored, and an empty value is still skipped.

Tests: a stack line with a file path, line and column in brackets; an "at:" line; a Windows path; a line with two paths; a line with none; "actual:" with a value, empty, and "actual: |-" with a block. Existing tests pass unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
