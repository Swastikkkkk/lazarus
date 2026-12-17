src/memory/lessons.ts exists (recordLessons, readLessons over runs/state/lessons.json) but nothing calls it. Wire it in so one night's failures shape the next night's plan.

1. Nurse records lessons. In src/nurse/morning.ts, after the report is written, turn each job.rejected and job.needs_human event of this night into one Lesson: jobId, kind (the job's concern from the planner.path or job events when present, else "unknown"), stage (map "verification" to "verifier"; keep policy, gate, surgeon, merge; anything else becomes "surgeon"), reasons (each cut to 200 characters, at most 5), nightId from the night.started event's runId, timestamp from the event. Keep only the last event per job. Call recordLessons with stateDir from LAZARUS_STATE_DIR or runs/state. A failure to record must not fail the report: log it once to stderr and go on. Return the count in MorningResult as lessonsRecorded.

2. Planner reads lessons. In src/agents/planner-agent.ts, read the 20 newest lessons with readLessons (same stateDir rule) inside planJobsWithAgent. Add them to the read_vitals tool payload as a lessons array of { jobId, kind, stage, reasons }, and add one line to the system prompt: put jobs whose kind failed at the same stage on the last two nights after the others, and say so in the reason. If reading fails, use an empty list.

3. Deterministic fallback. In the fallback path, move a job to the end of the plan when its kind has two or more lessons at the same stage. Order is otherwise unchanged. No job is dropped because of lessons.

4. Log one event planner.lessons with { count, demoted: [jobIds] }.

Tests with fakes and a temp state dir only: morning records one lesson per rejected job and survives a record failure; the read_vitals payload carries lessons; the fallback demotes a kind with two same-stage lessons and keeps the rest in order; an unreadable lessons file means no lessons.

Keep it under 300 lines. Touch only src/nurse/morning.ts, src/agents/planner-agent.ts, src/agents/planner.ts if the fallback lives there, and their tests. Do not touch night.ts, verifier.ts, triage.ts or gate.ts.
