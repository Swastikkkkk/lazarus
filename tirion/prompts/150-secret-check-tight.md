Tighten the no-secrets rule in src/policy/codegen-policy.ts. Change that file and test/policy/codegen-policy.test.ts only. Start writing code right away.

1. A line can carry more than one PEM header. Today only the first label is read, so `-----BEGIN CERTIFICATE-----...-----BEGIN PRIVATE KEY-----...` on one line passes. Judge every "-----BEGIN" in the line on its own; the line is fine only when each one is.
2. The rejection detail for a PEM header prints the whole line, so a key written on one line would land in the log. Print only the header itself, from "-----BEGIN" to its closing "-----", at most 60 characters.
3. Read the diff by its structure, so content cannot fake a file header: "diff --git " starts a new file, the "--- " and "+++ " headers count only before the first "@@" of that file, and inside a hunk a line such as "+++ b/tests/x" is an added line and "--- a/x" is a removed line. Diffs in the existing tests that have "--- a/" and "+++ b/" but no "diff --git" line must keep working: there, a "--- " line directly followed by a "+++ " line and then "@@" starts a new file. Without an "@@" line anywhere, keep reading headers as today.
4. Replace PEM_LABEL_RE and PRIVATE_KEY_HEADER_RE with plain string code (indexOf, endsWith), so SonarQube S8786 has nothing to flag.

Tests for each point, including: public then private header on one line; a one-line key whose body never appears in the detail; an added line "++ b/tests/ssl/a.key" that must not change the current file; a real git diff of two files with hunks. Existing tests pass; change an assertion only where it checks the printed line.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
