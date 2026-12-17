Give the crew a memory between nights. Design context is in docs/UPGRADE.md, section 2 ("Lessons"). Read it first.

@future-agi/omega-memory is installed and exports ActionEpisodeLedger. Before writing code, read its type declarations in node_modules to confirm the constructor and method signatures, and how it persists to disk. Do not guess them.

Build this:
1. src/memory/lessons.ts: a small module around ActionEpisodeLedger stored under the run state directory (the same base directory the checkpoint store uses, from src/config.ts). Export recordLessons(night) and readLessons(limit). A lesson is one rejected or needs-human job: job id, kind, the stage that failed (policy, verifier, gate, surgeon), the reasons, the night id and a timestamp. Never store secrets, full diffs or file contents, only the short reason text.
2. The Nurse (src/nurse/) calls recordLessons at the end of the morning report for every job that did not merge. Log a lessons.recorded event to the JSONL log with the count.
3. The Planner reads lessons before planning. In the deterministic planner, a job kind that failed at the same stage on 2 or more past nights is moved to the end of the list and marked with the lesson reason. In the Planner agent (src/agents/planner-agent.ts, if it exists), the lessons are passed to the read_vitals tool output. Log a lessons.read event with the count.
4. The morning report shows a short "Lessons carried forward" section listing them.

Tests: lessons survive a new process (write, then read with a fresh ledger in the same temp directory); the Nurse records only unmerged jobs; the planner reorders a kind that failed twice; an empty or missing ledger is handled.

Rules:
- Unit tests use fakes and temporary directories only. No network, no real model call, no real Tirion or Sonar call.
- Do not create or change anything under .github/, tirion/ or docs/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push for this repo. The workflow commits.
- Do not add any suppression, exclusion, skipped test or .only. Do not change the codegen policy rules.
- Keep the change small: under 400 changed lines. Touch only the files this needs, so it does not conflict with other runs.
- Keep every existing test passing. Keep branch coverage of each new or changed file at 85% or more.

Before you finish, run npm run build, npm test and npm run test:coverage and make them pass.

Your final reply should be short: files added and changed, the omega-memory signatures you used, the test count and coverage of src/memory/lessons.ts.
