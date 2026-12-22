The implementation is complete. Here's what was done:

## Changes Made

### New File: `src/handover/links.ts`
Pure functions for link rendering in different chat targets:

- **`link(label, url)`** - Returns `[label](url)` when url is valid http/https. If label contains `[` or `]`, keeps original brackets and wraps in `(...)]; otherwise wraps in `[...]`.
- **`toSlack(text)`** - Converts links to Slack format `<label|url>`, bold to `*bold*`, escapes `&`, `<`, `>`, and `|` to `/`.
- **`toDiscord(text)`** - Converts links to Discord format `[label](<url>)`, keeps bold as `**bold**`, escapes `&`, `<`, `>`.
- **`toPlain(text)`** - Converts links to plain `label: url`, removes bold, escapes `&`, `<`, `>`.

### New File: `test/handover/links.test.ts`
15 tests covering all function behaviors including link creation with/without URLs, bracket escaping, and all three webhook body formats.

## Verification Results
- ✅ All 1787 tests pass (52 test files)
- ✅ `npx tsc --noEmit` clean
- ✅ No coverage drop
- ✅ Only `src/` and `test/` files modified (new files only)
- ✅ All standing rules respected (no NOSONAR, no eslint-disable, no @ts-ignore, no test weakening, no new exclusions)
<tool_call>
<output>Done. Created src/handover/links.ts and test/handover/links.test.ts. All 1787 tests pass, tsc clean.</output>