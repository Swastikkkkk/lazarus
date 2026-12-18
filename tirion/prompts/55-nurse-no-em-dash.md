The Nurse's model note in night 4 contained an em dash ("needs_human — surgeon ended..."). Reports must never contain U+2014 or U+2013. Touch only src/nurse/nurse-agent.ts and test/nurse/nurse-agent.test.ts. Under 50 lines.

1. Add to the instruction list near line 93: "Write plain sentences. Never use em dashes or en dashes."
2. After the model's note passes validation (around line 276 to 310), clean every string in headline, notes and nextNight: replace " — " and " – " with ", ", then any remaining U+2014 or U+2013 with "-". Validation of lengths and job ids runs on the cleaned text.

Tests: a model note with "J05: needs_human — no change" comes back as "J05: needs_human, no change"; a note with "a—b" comes back as "a-b"; the fallback note has no dash characters. Run test/nurse/nurse-agent.test.ts first, then the whole suite. Everything must pass, no skipped tests.
