All checks pass. Let me provide a summary:

**Changes made:**

1. **src/nurse/markdown.ts** - 3 changes:
   - Line 24: `# Morning report — ${name}` → `# Morning report: ${name}`
   - Line 127: `- ${title} —` → `- ${title}:`
   - Lines 77-80: Chart source now prints relative link with filename as link text (or just filename when path is outside repo)

2. **src/nurse/html.ts** - 2 changes:
   - Line 32: `<title>Lazarus chart — ${name}</title>` → `<title>Lazarus chart: ${name}</title>`
   - Lines 67-72: Chart source now prints as link with filename when relative, or just filename when absolute path

3. **src/nurse/chart.ts** - 1 change:
   - Line 341: `${event.job} — ` → `${event.job}: ` (in complication text)

4. **test/nurse/report.test.ts** - Updated 3 existing assertions and added 2 new tests:
   - Updated test expectations for new output format
   - Added test: "contains no U+2014 em dash character"
   - Added test: "Chart source line holds no absolute path"

**Test results:** 578 tests pass (all), build passes, coverage at 93.58% statements.