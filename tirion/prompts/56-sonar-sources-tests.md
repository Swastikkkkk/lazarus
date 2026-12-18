Sonar counts the patient's test files as source code. request has no sonar-project.properties, so the scanner uses sonar.sources=. and the tests/*.js files show as 0% covered, which pulled overall coverage down to 36% after the nyc 15 upgrade. Let the night tell the scanner which folders are source and which are tests. Touch only src/agents/gate.ts and test/agents/gate.test.ts. Under 80 lines.

1. buildSonarScannerArgs gets two optional options, sources and tests. When set and not blank after trim, push `-Dsonar.sources=<value>` and `-Dsonar.tests=<value>`. Put them right after the organization arg. When unset or blank, push nothing, so today's args stay exactly the same.
2. In runGate, read env.LAZARUS_SONAR_SOURCES and env.LAZARUS_SONAR_TESTS (trimmed, blank means unset) and pass them to the job scan's buildSonarScannerArgs call.
3. runRestoreScan already gets env. Read the same two values there and pass them to its buildSonarScannerArgs call, so the restore scan measures the same scope as the job scan.
4. Do not add any exclusion, inclusion or other scanner property. coverageExclusions and lcovReportPath stay as they are.

Tests, all with the existing mocked runner and fetch (no real scanner, no network):
- buildSonarScannerArgs with sources "index.js,request.js,lib" and tests "tests" includes both args; with neither, the result equals today's output; with "  " for both, no sources or tests arg.
- runGate with LAZARUS_SONAR_SOURCES and LAZARUS_SONAR_TESTS in env passes both args to the runner; without them, neither arg is passed.
- In main mode with a failing gate that triggers the restore scan, the restore scan's runner call also gets both args.

Run test/agents/gate.test.ts first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests.
