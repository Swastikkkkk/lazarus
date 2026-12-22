Free model endpoints go silent for 20 to 60 minutes and then come back. Today the Surgeon skips a silent or fast-failing model for the rest of the night, so one short outage can cost six hours, and each job burns its tries while nothing answers. Change src/agents/surgeon.ts, src/night.ts and their tests only. Start writing code right away.

surgeon.ts
1. A stalled or benched entry counts for 30 minutes, not for the whole night. The two state files keep, per "profile|model", the time of the last stall or fast failure (ISO string, from the injected clock); an older entry is treated as absent. Files in the old format mean nothing is remembered. For the bench, two fast failures within 30 minutes bench the model.
2. When a try ends without one model having done any work (every entry was skipped, silent, or failed fast, and the worktree is clean), the result's error is exactly NO_MODEL_AVAILABLE_REASON = "no Surgeon model is available right now". Export the constant. Where today's result says ALL_MODELS_SILENT_REASON, keep that text only when at least one model did start work.

night.ts
3. When an attempt fails with NO_MODEL_AVAILABLE_REASON, it does not count as a try: no job.rejected, no attempt used. Log night.models_down { jobId, attempt, waitMinutes: 10, minutesLeft }, sleep 10 minutes with the injected sleep, and run the same attempt again with fresh Surgeon checkpoints for it. Do that while the deadline leaves room for a wait plus a full try (needMinutes). When there is no room, end the job as "no time left for a retry" does today.
4. Log night.models_back { jobId, minutesDown } when an attempt works again after a wait.

Tests with fakes and a fake clock: a stall forgotten after 30 minutes and still held after 29; the bench likewise; old-format files; one outage of 30 minutes in which a job waits three times, then merges on attempt 1; an outage until the deadline; a normal failure still uses a try.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
