Make the Nurse a real Omega agent on top of the deterministic morning report, the same way the Planner and Triage agents work.

1. New file src/nurse/nurse-agent.ts. After buildMorningModel, run an Omega agent with id "nurse" and one read-only tool read_night that returns the night's facts from the model: jobs with status (merged, rejected, needs_human), stage and short reasons, gate condition values when present, totals, and the triage diagnosis event if the log has one. No file contents, diffs or secrets.
2. The agent returns only JSON: {"headline": string (at most 140 characters), "notes": string[] (at most 5, each at most 200 characters), "nextNight": string[] (at most 3 suggestions, each at most 160 characters)}. Parse JSON out of a code fence or surrounding text like the Planner. Every job id the agent mentions must exist in the night; otherwise reject the answer.
3. On bad JSON, an unknown job id, missing NVIDIA_API_KEY, a model error or a 90 second timeout, use a deterministic summary from the model: headline with merged, rejected and needs-human counts; notes from the top rejection reasons; nextNight from the stages that failed most. Record which path ran and why.
4. Reuse omegaRunner and the model env vars from src/agents/planner-agent.ts. Make the runner injectable through MorningOptions for tests.
5. In src/nurse/morning.ts, put the headline, notes and next-night lines at the top of the markdown and html report under "Nurse's note", with "(written by the model)" or "(written without the model: <reason>)". Keep every existing section as it is. Add nurse { path, reason } to MorningResult.

Tests with fakes only: valid JSON lands at the top of both reports; a fenced answer parses; an unknown job id, bad JSON and a thrown runner each fall back with a reason; no key falls back; the existing report sections are unchanged.

Keep it under 350 lines. Touch only the new nurse-agent.ts, its test, src/nurse/morning.ts, markdown.ts and html.ts if needed, and their tests. Do not touch night.ts, the planner, verifier or gate.
