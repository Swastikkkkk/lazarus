A job the night skipped for time is counted as rejected in the morning summary. From a real test night (only event for J01 was night.time_left, nothing ran):

  Night closed: 0 merged, 1 rejected, 0 need a human
  What went wrong:
  - J01: skipped: not enough time left in the night

J01 was never tried, so "1 rejected" is wrong and reads like a failure.

Fix it in src/nurse/nurse-agent.ts (createReadNightTool totals and buildFallbackNote) and src/nurse/chart.ts or src/handover/summary.ts only where needed, plus their tests.

1. A job whose only outcome is a night.time_left skip (or a "skipped" complication) gets status "skipped", not "rejected". A job that ran and was rejected or needs a human keeps that status even if a later retry was skipped.
2. Add a skipped count to the totals. The headline mentions it only when it is above zero: "Night closed: 0 merged, 0 rejected, 0 need a human, 1 skipped for time". The Omega nurse gets the same facts through the read tool, so its headline can say it too.
3. A time skip is not a problem with the code, so list it under its own short line "Not started for lack of time: J01 (title)" instead of "What went wrong". If nothing else went wrong, "What went wrong" still says "Nothing went wrong."
4. Keep the summary under 1800 characters.
5. Tests with mocks for each point, using the example above as one fixture, plus a night with one merged job and one time skip.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
