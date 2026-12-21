# Lazarus demo, 3 minutes or less

Every shot shows a real page, file or log from the 6-hour night of Dec 22 (run 50873696548). Nothing staged. Numbers in brackets get filled in from that night's morning report.

| Time | Shot | What to say |
|---|---|---|
| 0:00-0:15 | npm page for request: deprecated banner, weekly downloads | request is deprecated and still downloaded about 14 million times a week. Every company has code like this that nobody owns. Lazarus is a night crew of AI agents that looks after it while you sleep. |
| 0:15-0:35 | Slack: `/lazarus goodnight 6`, then the reply "Good night. 6 h shift starting." | I start the night from Slack or Discord, where my team already works. |
| 0:35-1:05 | Jira board "Lazarus Night Crew": four tickets with plain names, one per agent avatar, then a ticket moving To Do to In Progress to Gate | Omega plans the night and files the jobs in Jira. Tirion picks one up and writes the fix. SonarQube holds it at the gate. Omega merges it only when the gate passes. The tickets move on their own and are assigned to whichever agent has them. |
| 1:05-1:25 | Slack #all-lazarus-night-shift: the line for each new ticket and each move | Every move posts one line to Slack and Discord, so nobody has to watch the board. |
| 1:25-1:45 | A GitHub issue on the lazarus repo: the job, "Who does what", the link back to Jira, then its comments | Each ticket also opens a GitHub issue that explains the job in plain words, linked both ways, so anyone outside the Jira workspace can follow it. |
| 1:45-2:05 | Lazarus repo: tirion/prompts, one prompt and its "tirion: NNN" commit | Every line of Lazarus was written by Tirion, one prompt at a time, and each commit lands only if the build and [1452] tests pass. |
| 2:05-2:35 | Morning report HTML: the ICU monitor, the headline, the "Checked by Future AGI" section | The morning report charts the night like an ICU monitor: [N] merged, [N] need a person, [N] with no safe fix. Future AGI checks the report's own claims against the night's log. |
| 2:35-2:50 | SonarQube Cloud: Lazarus project, quality gate Passed | Lazarus itself passes SonarQube's gate. |
| 2:50-3:00 | docs/SETUP.md, then the repo URL | You can run the same crew on your own repo with your own Jira, Slack and Discord in about 45 minutes. Lazarus. Bring dead code back overnight. |
