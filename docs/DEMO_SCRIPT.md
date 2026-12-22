# Lazarus demo, 3 minutes or less

The video must show three things: Tirion building the project, the agents at work, and the pull-the-plug test. Every shot is a real page, file or log. Nothing staged.

Real runs used here:

- **Pull the plug, Dec 22:** run [51062746920](https://github.com/Swastikkkkk/lazarus/actions/runs/51062746920) was cancelled in the middle of a job, and [51064787286](https://github.com/Swastikkkkk/lazarus/actions/runs/51064787286) resumed it. One log: `runs/2026-12-22T12-56-35Z.jsonl`.
- **The 6-hour night:** fill in its run id, log and numbers after it has run. Until then, do not claim a 6-hour run in the video.

| Time | Shot | What to say |
|---|---|---|
| 0:00-0:15 | npm page for request: deprecated banner, weekly downloads | request is deprecated and still downloaded about 14 million times a week. Every company has code like this that nobody owns. Lazarus is a night crew of AI agents that looks after it while you sleep. |
| 0:15-0:30 | Slack: `/lazarus goodnight 6`, then the reply | I start the night from Slack or Discord, where my team already works. |
| 0:30-0:55 | Jira board: tickets with plain names, one moving To Do to In Progress to Gate to Done | Omega plans the night and files the jobs in Jira. Tirion writes the fix. SonarQube holds it at the gate. Omega merges it only when the gate passes. |
| 0:55-1:10 | Slack or Discord channel, then a GitHub issue with its comments | Every move posts one line to chat and one comment on a linked GitHub issue. This job says "Partly fixed: 16 of 20", because the crew reports what is left, too. |
| 1:10-1:35 | `tirion/prompts/144-split-test-job.md`, its "tirion: 144" commit, then `tirion/logs/` | Tirion wrote the code of Lazarus, one prompt at a time, and every session log is in the repo. |
| 1:35-2:15 | Pull the plug: cancel the running night in the middle of a job. Start it again. Show the log: `surgeon.started`, then `night.resumed` "resumed at job 1 of 6, 10 steps skipped", then `job.merged` | Now I pull the plug in the middle of a job. I start it again. It picks up at the same job, on the same ticket, in the same log, and says how long it was down. Then it merges the fix. |
| 2:15-2:40 | Morning report: the monitor, the headline, tests before and after | In that night the patient went from 34 failing tests to 6. Two fixes merged, one job was already cured by the first fix, and the report says what still fails. |
| 2:40-2:50 | SonarQube Cloud: Lazarus project, main branch, quality gate Passed | Lazarus itself passes SonarQube's gate on main. |
| 2:50-3:00 | docs/SETUP.md, then the repo URL | You can run the same crew on your own repo in about 45 minutes. Lazarus. Bring dead code back overnight. |
