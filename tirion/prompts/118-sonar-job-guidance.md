Two SonarQube fixes in night-50546059890 changed the patient's behaviour. Give the Surgeon better guidance for SonarQube jobs. Change src/agents/planner.ts and test/agents/planner.test.ts only.

Replace the smells and bugs entries of CONCERN_GUIDANCE with guidance that keeps behaviour exactly the same. It must say, in plain sentences:
- Fix the listed issues without changing what the code does for any input. Do not change any existing test, and never edit an expected value in a test to make it pass.
- Never change a hash, cipher or signature algorithm, key size or encoding that a protocol or a published format requires (for example SHA-1 in OAuth 1.0 body hashes and HMAC-SHA1 signatures, or MD5 in HTTP Digest authentication). If the only fix for an issue is to change such an algorithm, leave the code as it is and write "no safe fix: <rule> in <file> is required by <protocol>" in your final answer.
- When adding a compare function to Array.prototype.sort, keep the default order exactly: compare by UTF-16 code units, for example `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`. Do not use localeCompare, which depends on the locale and changes the order of mixed-case keys.
- Never add eslint-disable, NOSONAR or any other suppression comment.
Also add these lines to the prompt note of per-file SonarQube jobs. Tests: the Surgeon prompt for a smells job and a bugs job contains each of these rules; security and deps guidance is unchanged.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
