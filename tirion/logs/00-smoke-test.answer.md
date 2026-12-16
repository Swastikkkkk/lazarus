Lazarus: an AI night crew that revives abandoned repos overnight — build green on current Node, deps patched, tests added, fixes gated by SonarQube.
Patient: request/request (deprecated, ~14M weekly downloads), revived on fork Swastikkkkk/request; nothing upstream.
Crew: Triage → Planner → Surgeon (Tirion) → Verifier → Gate → Night Nurse.
Crash safety: state in `runs/state/night.json` saved write-then-rename after each step; restart resumes the interrupted job, skipping finished ones.
First build step: scaffold — TypeScript project, state store, JSONL logger, tests, CI with coverage + SonarQube scan.

(79 words; no files touched, nothing installed.)