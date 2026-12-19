The 6-hour run (night-50357761156) merged 22 fixes, but its morning report says "What changed: No measurable change." That is wrong. Measured by hand on the same commits, npm audit went from 72 warnings to 40 and outdated packages from 17 to 3. The cause is in src/night.ts: the "after" vitals are re-measured only when `reason !== "NIGHT_MAX_HOURS"`, and a timed night always ends with NIGHT_MAX_HOURS, so a full night never measures its result.

Change src/night.ts, src/handover/summary.ts and their tests:

1. Re-measure the after vitals whenever at least one job merged, whatever the finish reason (plan_complete, NIGHT_MAX_HOURS or NIGHT_MAX_JOBS). The night already stops starting jobs with a full Surgeon try plus the verify margin still in hand, and the workflow leaves 12 more minutes, so there is time. Keep the existing try/catch and night.vitals.after_failed event.
2. Bound the re-measure: give it its own time limit from LAZARUS_AFTER_VITALS_MINUTES (default 10, must be a positive number, invalid stops the night before the first job like the other budgets). On timeout log night.vitals.after_failed with reason "timed out after N minutes" and finish the night.
3. In src/handover/summary.ts, when there are no after vitals at all, write "Not re-measured this night." under "What changed:" instead of "No measurable change." Keep "No measurable change." only when after vitals exist and nothing moved.
4. Tests with mocks: a night ending by NIGHT_MAX_HOURS with merges re-measures and logs triage.vitals with phase "after"; a night with no merges does not; a re-measure that throws or times out logs night.vitals.after_failed and the night still finishes; the summary text for both cases in point 3.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
