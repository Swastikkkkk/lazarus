One log file can now hold several restarts of the same night: night.started once, then a night.resumed event with { runId, sinceLastEventSeconds } for each restart. Make the morning report show that. Change src/nurse, src/cli-report.ts if needed, and their tests only. Start writing code right away.

The report reads one file that holds several restarts: hours on shift run from the first to the last event, "Restarts survived" counts night.resumed, and it shows the total time of the gaps as "Time down between restarts". Reports of older nights with two files keep working as they do now.

The Nurse agent's facts carry the restarts and the time down, so its note can say them. Tests: a log with two restarts, one with none (output unchanged), an older night in two files, and a night.resumed without the seconds field.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. New code needs tests for every branch, so coverage does not drop below 97.4% lines and 88.4% branches.
