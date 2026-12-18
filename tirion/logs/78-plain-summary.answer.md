All checks pass. Let me do a quick summary of what was created/changed:

1. **Created `src/handover/summary.ts`** - Exports:
   - `buildPlainSummary(model, options)` - builds plain-text summary under 1800 chars with: context, what changed (with plain labels and better/worse indicators), fixed (up to 8 with "and N more"), what went wrong (up to 5 lines), needs you, and links
   - `summaryDiscordMessage(summary)` - creates Discord message with content cut to 1990 chars at line break, empty embeds

2. **Created `test/handover/summary.test.ts`** - 16 tests covering:
   - Full text with all sections
   - Null hoursOnShift handling
   - "No measurable change" when nothing changed
   - "No fixes were merged" when no treatments
   - Singular "1 fix" in subject
   - 8-item cap with "and N more"
   - 5-line cap for complications+failures
   - "Nothing went wrong" / "Nothing needs you" empty states
   - Only provided links included
   - Unknown vitals labels pass through
   - nurseHeadline as first line
   - Discord message 1990 char cutoff at line break

3. **Modified `src/cli-report.ts`** - After writing morning report:
   - Builds plain summary (nurseHeadline from note, URLs from env vars)
   - Writes `morning-<date>.txt` next to markdown report
   - Posts to Discord if configured, prints "Discord: posted" or "Discord: not posted (reason)"
   - Discord failures never change exit code
   - Never prints tokens or webhook URLs

**Test results**: 758 tests pass, build passes, `tsc --noEmit` passes, coverage 96.2% (summary.ts at 100%).