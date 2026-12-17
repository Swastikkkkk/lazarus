Let the night choose how long one Surgeon try may take. Today src/agents/surgeon.ts fixes TIRION_TIMEOUT_SECONDS at 5400, so a dry run spends up to 90 minutes on one try.

1. Read LAZARUS_SURGEON_TIMEOUT_MINUTES from the environment when the Surgeon runs Tirion. It must be a positive number; default 90 when it is unset. An invalid value fails fast with a clear error before any job starts, the same way readBudget in src/night.ts treats NIGHT_MAX_JOBS.
2. Use it for the Tirion --timeout argument and the process timeout, in seconds and milliseconds.
3. Put the value in the surgeon.started event detail as timeoutMinutes.
4. Document it in the README next to NIGHT_MAX_HOURS and NIGHT_MAX_JOBS.

Tests: default 90 when unset; a set value reaches the Tirion arguments and the process timeout; an invalid value is rejected before any job starts. Use fakes, no real Tirion.

Keep the change under 200 lines. Touch only surgeon.ts, night.ts if the check belongs there, their tests and the README.
