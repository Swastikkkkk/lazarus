# Lazarus demo, 3 minutes or less

Every shot shows a real file, log or page. Nothing staged.

| Time | Shot | What to say |
|---|---|---|
| 0:00-0:15 | npm page for request: deprecated banner, weekly downloads | request is deprecated and still downloaded about 14 million times a week. Nobody maintains it. Lazarus is a night crew of AI agents that looks after it while I sleep. |
| 0:15-0:40 | Lazarus repo: tirion/prompts list, then one prompt and its commit "tirion: NNN" | Every line of Lazarus was written by Tirion. I write a prompt, Tirion builds it in GitHub Actions, and the commit lands only if the build and tests pass. |
| 0:40-1:05 | src/agents folder, then README crew table | The crew runs on Omega: Triage measures the patient, the Planner writes jobs with checkable done conditions, the Surgeon is Tirion, the Verifier reruns tests and waits for the SonarQube gate, and the Nurse keeps the chart. |
| 1:05-1:35 | Night 6 in Actions (runs 50683476196 and 50719592769), then runs/2026-12-20T21-42-27Z.jsonl scrolling (job.started, tests.result, gate.result, job.merged) | Night 6 ran unattended for 6 hours 14 minutes, 3:12 to 9:26 AM IST. Each job gets its own branch. Nothing merges unless tests and the SonarQube quality gate pass. When the fixes ran out, the crew kept watch every 20 minutes for new advisories, Sonar issues or upstream commits. |
| 1:35-2:00 | Leg 1's last line (03:10 UTC night.watch), then leg 2's runs/2026-12-21T03-16-10Z.jsonl: night.resumed "resumed at job 6 of 6, 60 steps skipped" | GitHub stops a runner at 6 hours. The next leg started on a new runner six minutes later, restored the checkpoint and picked up where the first one stopped. |
| 2:00-2:35 | Night 6 morning report: reports/50719592769/morning-2026-12-20.html (headline "2 of 7 jobs merged, 3 need a human, 2 correctly left unchanged by protocol, 6.2 hours on shift with 1 restart"), then before and after, the No safe fix section | The morning report. Across the nights: critical vulnerabilities 11 to 0, high 24 to 0, total warnings 72 to 21. And when a fix would break a protocol, like MD5 in Digest auth, the crew says no safe fix instead of forcing it. |
| 2:35-2:55 | SonarQube Cloud: Lazarus project, quality gate Passed on main | Lazarus itself passes SonarQube's gate on main. |
| 2:55-3:00 | Repo URL | Lazarus. Bring dead code back overnight. |
