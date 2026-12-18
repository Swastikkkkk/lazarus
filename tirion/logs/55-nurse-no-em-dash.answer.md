All checks pass. Here's the summary:

**Changes made:**
1. **src/nurse/nurse-agent.ts** (2 changes):
   - Added instruction "Write plain sentences. Never use em dashes or en dashes." to the system prompt (line 96)
   - Added `cleanNurseNote()` function that runs after validation to replace " — " and " – " with ", ", then any remaining U+2014 (em dash) or U+2013 (en dash) with "-"

2. **test/nurse/nurse-agent.test.ts** (3 new tests):
   - Test that em dashes with spaces are converted to commas in headline, notes, and nextNight
   - Test that bare em dashes and en dashes are converted to hyphens
   - Test that the fallback note contains no dash characters

**Verification:**
- ✅ `npm run build` - passes
- ✅ `npm test` - 590 tests pass
- ✅ `npm run test:coverage` - passes with 93.37% overall coverage (nurse-agent.ts at 88.43% line coverage)