The Future AGI line in the morning card can come out empty ("Future AGI: ") when a night has no ticket checks and no cloud keys. Change summarize in src/eval/futureagi.ts and its tests in test/eval/futureagi.test.ts only. Start writing code right away.

1. The text always says something. Segments in this order, joined with ", ": "handover grounded <score>" and "facts <score>" when cloud results exist; "<passed> of <total> offline checks passed" counting every local check (handover and tickets together); and "cloud scores off (no Future AGI keys)" when no cloud results were given at all, or "cloud not scored" when cloud results exist but none got a score.
2. Example with no keys: "Future AGI: 4 of 5 offline checks passed, cloud scores off (no Future AGI keys)". With keys: "Future AGI: handover grounded 0.92, facts 0.88, 5 of 5 offline checks passed".
3. scored, passed and lowest keep their current meaning.
4. Tests: the two examples above exactly; only the handover local check gives "1 of 1 offline checks passed, cloud scores off (no Future AGI keys)"; cloud results that all failed give "cloud not scored"; text is never "Future AGI: ".

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
