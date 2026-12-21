The plain summary that goes to Discord and Slack (src/handover/summary.ts) reads badly for night 6: "Fixed" shows one merge and "and 1 more" although there were only two; "What went wrong" pastes multi-line git errors three times for one job (J07) with runner paths; "Needs you" and "What went wrong" repeat the same jobs. Change src/handover/summary.ts and its tests only.

1. One line per job, never more. Group by job id: for each job show "J07 (Update uuid to the latest version): <reason>", where the reason is the job's last reason, cut to its first line, with absolute paths shortened to their last two parts, and cut at 140 characters with "...". A job that ends as needs a human is listed only under "Needs you", not also under "What went wrong"; "What went wrong" keeps the jobs that were rejected and then merged or skipped, and crashes.
2. Show up to 5 items in each list before "and N more" (fixes, needs you, what went wrong), and never write "and 1 more": show the item instead.
3. Fix titles: cut at 120 characters with "...".
4. A short header line before "What changed", "Lazarus night <date>: <hours> hours on shift, <restarts> restart(s), <merged> merged, <needs a human> need you, <no safe fix> no safe fix", built from the model's numbers.
5. Keep the whole message under Discord's 2000-character limit as today (the existing splitting or trimming stays); Slack gets the same text.
6. Tests: night 6's shape (2 merges, J01 and J03 and J07 needing a human with multi-line reasons, J04 and J05 no safe fix) gives both merges listed, one line per job under "Needs you" with no runner path and no repeat under "What went wrong", the header line, and no "and 1 more"; a list of 7 shows 5 and "and 2 more"; the message stays under 2000 characters.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
