<div align="center">

<img src="docs/logo.png" alt="Lazarus" width="110">

# Lazarus

**AI agents that fix abandoned code while you sleep.**

[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=Swastikkkkk_lazarus&metric=alert_status)](https://sonarcloud.io/project/overview?id=Swastikkkkk_lazarus)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=Swastikkkkk_lazarus&metric=coverage)](https://sonarcloud.io/project/overview?id=Swastikkkkk_lazarus)
[![CI](https://github.com/Swastikkkkk/lazarus/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Swastikkkkk/lazarus/actions/workflows/ci.yml?query=branch%3Amain)

[Website](https://lazarus-nightshift.vercel.app) · [Watch the night](https://lazarus-nightshift.vercel.app/comeback/2026-12-22T18-12-20Z) · [See everything](https://lazarus-nightshift.vercel.app/proof) · [Try your own repo](https://lazarus-nightshift.vercel.app/#scan) · [6-hour log](runs/2026-12-22T18-12-20Z.jsonl)

Built by team **7mod3** (Swastik Dutt, Tejas Mehra, Suryansh Pratap Singh, Dhruv Honwad) for the WeMakeDevs Night Shift hackathon, December 17 to 23, 2026

</div>

[![Watch the demo video, 2 min 47 s](docs/img/video.jpg)](https://youtu.be/I4l5vtG_IlE)

**[Watch the demo video](https://youtu.be/I4l5vtG_IlE)** (2 min 47 s)

## The problem

[`request`](https://www.npmjs.com/package/request) is an npm library with about **14 million downloads a week**. It has been abandoned since 2020. When we first checked it, it had **72 known security holes**, and nobody was going to fix them.

Every company has code like this: everyone uses it, nobody owns it.

Lazarus is named after the man who came back from the dead. You point it at an abandoned repo before bed, and it works on it until morning.

## How it works

```mermaid
flowchart LR
  A["Abandoned repo"] --> B["<b>Omega</b><br/>plans the night"]
  B --> C["<b>Tirion</b><br/>writes the fix"]
  C --> D{"<b>SonarQube</b><br/>good enough?"}
  D -- yes --> E["Merged"]
  D -- "no, here is why" --> C
  C -. "still stuck" .-> F["Left for a person"]
  E --> G["Morning report"]
  F --> G
```

- **[Omega](https://github.com/future-agi/omega) is the brain.** It checks the library, plans the jobs and saves every finished step. If the machine dies, the next one carries on.
- **[Tirion](https://www.tirioncode.com/) is the hands.** It writes every fix. It also wrote the code of Lazarus itself.
- **[SonarQube](https://www.sonarsource.com/products/sonarqube/cloud/) is the gate.** No pass, no merge.

| Step | Who | What happens |
|---|---|---|
| 1 | Omega | Installs the library, runs its tests and finds the security holes |
| 2 | Omega | Turns that into small jobs, each with a clear finish line |
| 3 | Tirion | Fixes one job at a time, on its own branch |
| 4 | SonarQube | Checks the fix, after the tests have run again. No pass, no merge |
| 5 | Omega | Writes the morning report |

Every rule and setting is in [How it works, in detail](docs/HOW_IT_WORKS.md).

## The 6-hour night

On December 22, Lazarus worked on `request` for **6 hours 21 minutes** with nobody watching, from 23:42 to 06:03 India time.

| | Before | After |
|---|---|---|
| Failing tests | 34 | **2** |
| Passing tests | 1,476 | **1,592** |
| Code covered by tests | 90.6% | **92.8%** |

**12 fixes merged.** SonarQube ran 58 checks on them and all 58 passed. Click any fix to see its code, who planned it and how long it took:

1. [Updated uuid](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J06)
2. [Fixed 2 failing tests in test-agentOptions.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J01)
3. [Fixed 10 failing tests in test-https.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J03)
4. [Added tests for auth.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J09)
5. [Added tests for getProxyFromURI.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J10)
6. [Added tests for helpers.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J11)
7. [Added tests for index.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J12)
8. [Added tests for cookies.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J13)
9. [Added tests for tunnel.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J14)
10. [Added tests for redirect.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J15)
11. [Added tests for har.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J16)
12. [Added tests for request.js](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z/J17)

**What did not get fixed:**
- 2 jobs still need a person: updating tape, and 2 failing tests in test-form-data.js. They ran out of time.
- The job for the tunnel tests also ran out of time, but another fix had already cured them by morning.
- 2 SonarQube warnings were left alone on purpose. They are about a weak hash that HTTP Digest and OAuth 1.0 require.

**Check it yourself:** [full log with timestamps](runs/2026-12-22T18-12-20Z.jsonl) · GitHub run [part 1](https://github.com/Swastikkkkk/lazarus/actions/runs/51132489800) and [part 2](https://github.com/Swastikkkkk/lazarus/actions/runs/51200456566)

> Part 1 is marked failed on GitHub because it reached our 330-minute limit. The night then moved to a second machine by itself and went on at job 15, with 107 steps skipped.
>
> This night kept its fixes in a [git bundle](reports/51200456566) instead of pushing them to `request`.

**Across our nights:** critical and high security holes went from [13 to 0 in one night](https://lazarus-nightshift.vercel.app/nights/2026-12-20T05-04-03Z), and all known holes from 72 to 8.

## We pulled the plug

![The log after the restart: job 1 of 6, 10 steps skipped, then merged](docs/img/pull-the-plug.jpg)

We cancelled a run in the middle of a job, then started it again on a new machine about 8 minutes later. It went back to the **same job**, skipped the **10 steps** it had already done, passed SonarQube and merged.

[The run we stopped](https://github.com/Swastikkkkk/lazarus/actions/runs/51062746920) · [the run that carried on](https://github.com/Swastikkkkk/lazarus/actions/runs/51064787286) · [the log](runs/2026-12-22T12-56-35Z.jsonl)

This works because every finished step is saved to disk before the next one starts. [Try it yourself](#pull-the-plug-yourself).

## Your whole team can see it

![One ticket, shown in Jira, GitHub, Slack and Discord at the same time](docs/img/one-ticket-four-places.jpg)

Omega opens tickets for the jobs it plans, and they move by themselves. One move shows up in four places, and nobody updates anything by hand.

| Where | What happens there |
|---|---|
| **Jira** | Omega opens a ticket. It is assigned to Tirion for the fix, SonarQube for the check, then marked done. |
| **GitHub** | Each ticket has a linked issue. It gets a comment on every move and closes itself. |
| **Slack** | One short line per move, with links. |
| **Discord** | The same, for teams that live there. |

If the crew gets stuck, the ticket is assigned to you. In Slack and Discord you can also type `/lazarus status`, `report`, `goodnight 6` or `wakeup`.

[The ticket in the picture](https://github.com/Swastikkkkk/lazarus/issues/18) · [every ticket](https://github.com/Swastikkkkk/lazarus/issues?q=label%3Anight-job)

## The Comeback, our morning report

![The Comeback: 381 minutes, 12 fixes, 58 checks passed, 2 jobs still need you](docs/img/comeback.gif)

Nobody wants to read a report at 8 AM. So your night plays back as a short story with a voice: how long the crew worked, what merged, what passed, and what still needs you. For each job that is left, it gives you a prompt to finish it.

A card lands in Slack and Discord every morning, and the tickets in Jira and GitHub are already up to date. **[Watch it with sound](https://lazarus-nightshift.vercel.app/comeback/2026-12-22T18-12-20Z)**.

## How Tirion built Lazarus

![A real Tirion session: it reads the code, writes the change and runs the tests](docs/img/tirion-building.jpg)

One prompt goes in. Tirion reads the code, writes the change and runs the tests. More than 185 sessions like this wrote all the TypeScript in `src/` and `test/`. Today it has **1,871 passing tests** and **94.4% coverage**.

[Every prompt](docs/TIRION_PROMPTS.md) · [every session log](tirion/logs) · [the commit in the picture](https://github.com/Swastikkkkk/lazarus/commit/c9d1174) · [live SonarQube result](https://sonarcloud.io/project/overview?id=Swastikkkkk_lazarus)

## Try it

**In 1 minute, with nothing to install:** paste a GitHub link on [the website](https://lazarus-nightshift.vercel.app/#scan) and watch the crew plan it. This is a preview, nothing in your repo is changed.

**For real, on your own repo** (about 45 minutes, all on free plans):

1. Fork this repo, and fork the repo you want to fix.
2. Add your fork to [SonarQube Cloud](https://sonarcloud.io).
3. Add two secrets to your Lazarus fork: `SONAR_TOKEN`, and a free `NVIDIA_API_KEY` from [build.nvidia.com](https://build.nvidia.com).
4. Open **Actions > night > Run workflow**, enter your repo and press Run.

Jira, Slack and Discord are optional. [The setup guide](docs/SETUP.md) covers each step.

| Setting | What it does |
|---|---|
| `target_repo_url`, `target_branch` | The repo to fix |
| `sonar_project_key` | Its SonarQube Cloud project |
| `max_jobs`, `minutes` | How long the crew may work |
| `plan_concerns` | What to work on, like `security,deps` |
| `push_patient` | `false` keeps the fixes out of your repo, to try it safely |
| `fresh` | Start a new night instead of carrying on with the last one |

### Pull the plug yourself

1. Copy `.env.example` to `.env`, fill it in, and set `LAZARUS_RUN_ID=plug-test`.
2. Start it: `npm ci && npm run build && set -a && . ./.env && set +a && npm run night`
3. When the log shows `job.started`, wait a minute and press Ctrl+C.
4. Run the same command again. It carries on in the same log with `night.resumed`.

On GitHub: cancel a running `night` workflow, then start it again with `prev_run` and `night_id` set to the cancelled run's id.

## All the links

| What | Where |
|---|---|
| Website | [lazarus-nightshift.vercel.app](https://lazarus-nightshift.vercel.app) |
| Demo video | [youtu.be/I4l5vtG_IlE](https://youtu.be/I4l5vtG_IlE) |
| Every result in one place | [See everything](https://lazarus-nightshift.vercel.app/proof) |
| The 6-hour log | [runs/2026-12-22T18-12-20Z.jsonl](runs/2026-12-22T18-12-20Z.jsonl) |
| Every log, good and bad | [runs/](runs) |
| Every written report | [reports/](reports) |
| SonarQube, Lazarus | [live result](https://sonarcloud.io/project/overview?id=Swastikkkkk_lazarus) |
| SonarQube, `request` | [live result](https://sonarcloud.io/project/overview?id=Swastikkkkk_request) |
| Our repaired copy of `request` | [Swastikkkkk/request](https://github.com/Swastikkkkk/request/commits/master) |
| Every ticket | [GitHub issues](https://github.com/Swastikkkkk/lazarus/issues?q=label%3Anight-job) |
| Rules, settings and other nights | [How it works, in detail](docs/HOW_IT_WORKS.md) |
| Setup guide | [docs/SETUP.md](docs/SETUP.md) |
| What the video shows, and its sources | [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md) |

## Tools used

- **Tirion** (Sonar) writes the code in this repo and every fix. It runs on free models: Qwen and Nemotron on NVIDIA's endpoint, with gpt-oss on Groq as a backup.
- **Omega** (Future AGI) runs the agents, saves their steps and traces every call. The Future AGI evaluation SDK checks each morning report against the log.
- **SonarQube Cloud** is the quality gate for this repo and for every fix.
- **Jira, GitHub, Slack and Discord** are where the team follows the night.

**Other AI tools besides Tirion:** Claude (Anthropic) helped plan the work, write the Tirion prompts, the GitHub workflows and the docs, and review what Tirion wrote. It also built the website and the demo video, whose voice is the open Kokoro model.

## License

Apache-2.0
