The plain morning summary that goes to Discord repeats itself and can contradict itself. From a real test night:

  Night closed: 0 merged, 1 rejected, 0 need a human
  What went wrong:
  - J01: J01 was rejected at surgeon: Tirion exited with code 1
  - J01: J01: Tirion exited with code 1
  - the log ends without night.finished: the night never closed cleanly
  - J01 (Upgrade karma ...) failed: J01 was rejected at surgeon: Tirion exited with code 1; J01: Tirion exited with code 1.

Fix it in src/handover/summary.ts, src/nurse/nurse-agent.ts (the fallback headline) and src/nurse/chart.ts only where needed, plus their tests.

1. One line per job in "What went wrong": merge complications and failures by job id, keep the clearest reason once, and never print the job id twice ("J01: J01 ..."). Show the job title once, shortened to about 60 characters. Night-level problems (no night.finished) stay as their own line.
2. Plain words for common reasons: "Tirion exited with code 1" becomes "Tirion stopped before finishing the change"; a time skip (event night.time_left, if present) becomes "skipped: not enough time left in the night"; "no time left for a retry" stays as is.
3. The fallback headline must match what happened. When the log has no night.finished, say "Night stopped early: N merged, N rejected, N need a human" instead of "Night closed: ...". Keep "Night closed" when it did finish.
4. Keep the whole summary under 1800 characters so it fits one Discord message; trim the job list with "and N more" if needed.
5. Tests with mocks for each point, using the example above as one fixture.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
