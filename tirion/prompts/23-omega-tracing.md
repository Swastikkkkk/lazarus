Trace every Omega agent call and show the trace ids in the morning report.

1. Read the type declarations of traced in node_modules/@future-agi/omega-sdk (and omega-core if it is re-exported) before writing code. Do not guess the signature. Note that runAgent's RunOutput already carries a traceId; use it where it exists.
2. Wrap the Planner agent call, the Surgeon's Tirion session and the Gate's Sonar poll with traced, so each produces a trace id. Log the trace id in that step's JSONL event and save it in the job's checkpoint detail.
3. In the morning report (src/nurse/markdown.ts, html.ts and chart.ts), each job row shows its trace ids, and the night summary shows the Planner's trace id and which path it took (agent or fallback).

Tests: traced is replaced with a fake that returns fixed ids; the ids reach the log, the checkpoint and both report formats; a step without a trace id renders as "none".

Keep the change under 400 lines and touch only the files this needs.
