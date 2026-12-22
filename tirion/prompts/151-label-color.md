Two small fixes. Change src/jira/issues.ts, src/agents/triage.ts and their tests only. Start writing code right away.

1. issues.ts: GitHub's label API takes the color as six hex digits without a leading "#". LABEL_COLOR is "#0e8a16", so GitHub answers 422, which ensureLabel takes for "already exists", and the label is never made. Use "0e8a16".
2. issues.ts: a 422 on the label request means "already exists" only when the JSON body has an errors entry with code "already_exists". Any other 422, or a body that does not parse, is a failure like a 500: forget the promise so the next call tries again, and go on with the issue call. Never put the body into a message.
3. triage.ts, parseFailedTestGroups: tape prints a long value as a YAML block, "actual: |-" (or "|", ">", ">-") with the value on the next, deeper indented lines. Today the error saved is just "|-". Take the first non-empty line of that block instead, for example "{ [Error: certificate has expired] code: 'CERT_HAS_EXPIRED' }".

Tests: the exact request body {"name":"night-job","color":"0e8a16"}; 422 with already_exists is remembered; 422 with code "invalid" is forgotten and tried again; the block value for "|-" and ">-", an empty block, and a normal one-line value.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
