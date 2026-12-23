# Lazarus demo, 2:47

The finished video shows three things: Tirion building the project, the agents at work, and the pull-the-plug test. It is animated, and every number, log line and page in it comes from a real run. Parts of the logs are sped up.

| Time | What you see | Where it is from |
|---|---|---|
| 0:05 | An abandoned library: `request`, 14 million downloads a week, 72 known security holes | npm and the first night's audit |
| 0:15 | Team 7mod3, and what the name means | |
| 0:24 | Omega plans, Tirion writes, SonarQube decides | |
| 0:49 | **Tirion building Lazarus**: one prompt, the code it wrote, the tests, the commit | `tirion/logs/144-split-test-job.jsonl.gz`, commit `c9d1174` |
| 1:00 | **The agents at work** | `runs/2026-12-22T12-56-35Z.jsonl` |
| 1:02 | **Pull the plug**, then the restart 8 minutes later: same job, 10 steps skipped, merged | runs [51062746920](https://github.com/Swastikkkkk/lazarus/actions/runs/51062746920) and [51064787286](https://github.com/Swastikkkkk/lazarus/actions/runs/51064787286) |
| 1:13 | What was broken: certificates that expired in 2022. Omega found it, Tirion renewed them, SonarQube passed it | the same run |
| 1:22 | One ticket moving through Jira, GitHub, Slack and Discord | KAN-34, issue #18 |
| 1:51 | The Comeback of the 6-hour night: 381 minutes, 12 fixes, 58 checks passed, 2 jobs that still need a person | `runs/2026-12-22T18-12-20Z.jsonl` |
| 2:19 | **The 6-hour run**, step by step, from 0 to 6 h 21 min | `runs/2026-12-22T18-12-20Z.jsonl` |
| 2:27 | 13 critical and high security holes to 0 in one night, 72 known holes to 8 over all nights | `runs/` |
| 2:34 | Try your own repo | https://lazarus-nightshift.vercel.app |
