ICU monitor, step 1 of 2: the numbers for a hospital-monitor view of the night, with no HTML yet. Create src/nurse/monitor.ts and test/nurse/monitor.test.ts, and add an optional monitor field to MorningModel in src/nurse/chart.ts that buildMorningModel fills. Change nothing else. Start writing code right away.

1. buildMonitor(ordered: readonly NightEvent[], model: Pick<MorningModel, "admittedAt" | "dischargedAt" | "hoursOnShift" | "restarts">): MonitorModel.
2. MonitorModel = { startedAt: string | null, endedAt: string | null, beats: Beat[], tiles: Tile[] }.
3. Beat = { at: string, offset: number (0 to 1, where the event falls between startedAt and endedAt, clamped; 0 when either is null), kind: "merged" | "no_safe_fix" | "needs_human" | "handover", job?: string, label: string }. One beat per job.merged (label = job id), per job.no_safe_fix (label = job id), per job.needs_human (label = job id; only the last one per job, and none for a job that later merged), per night.resumed (label "handover"). Sorted by time.
4. Tile = { key, label, value: string, before?: string, after?: string, trend?: "better" | "worse" | "same" }. Exactly these tiles in this order:
   - "critical", label "Critical warnings": before and after from audit.counts.critical in the first and last triage.vitals event; value = after (or before when there is no later one); trend from before to after (lower is better).
   - "high", label "High warnings": the same from audit.counts.high.
   - "total", label "All warnings": the same from the sum of audit.counts low, moderate, high and critical.
   - "merged", label "Merged": the number of merged beats.
   - "no_safe_fix", label "No safe fix": the number of no_safe_fix beats.
   - "needs_human", label "Needs a person": the number of needs_human beats.
   - "hours", label "Hours on shift": model.hoursOnShift with one decimal, "unknown" when null.
   - "handovers", label "Shift handovers": model.restarts.
   An unreadable number shows as "unknown" and has no trend; never throw on missing or malformed fields.
5. Tests from event fixtures: night 6's shape (start, triage.vitals before with critical 0 high 0 and low 4 moderate 20, two merges, J04 and J05 no safe fix, J01 J03 J07 needs a human, one night.resumed, triage.vitals after with low 4 moderate 17) gives 2 merged beats, 2 no-safe-fix beats, 3 needs-human beats, 1 handover beat in time order with offsets between 0 and 1, and tiles with total before 24 after 21 trend better; a job that needed a human and then merged gives only a merged beat; a night with no triage.vitals gives "unknown" warning tiles; a night with no end gives offsets clamped to 0..1; buildMorningModel sets model.monitor.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
