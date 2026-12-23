<img src="docs/logo.png" alt="Lazarus" width="110">

# Lazarus

**[Watch the night](https://lazarus-nightshift.vercel.app/comeback)** · **[See everything: results, tickets, code, logs](https://lazarus-nightshift.vercel.app/proof)** · **[Try your own repo](https://lazarus-nightshift.vercel.app/#scan)**

**Your company runs on code nobody maintains. Lazarus brings it back overnight.**

`request` was the HTTP library for Node.js. It was deprecated in February 2020, and its last real change was merged in 2018. It still gets around 14 million downloads a week. That's a big part of the JavaScript world running on code nobody looks after: a build that no longer passes on current Node, dependencies with known CVEs, and over a hundred issues that will never get an answer.

Every company has its own version of this: the internal service nobody touched in years, the library everyone depends on and nobody owns.

Lazarus is a night crew of AI agents. You point it at an abandoned repo before you go to bed. By morning the patient builds again on current Node, its vulnerable dependencies are replaced, it has tests, and SonarQube shows the drop in issues. Every change is written by Tirion and nothing is merged until SonarQube passes it.

## The 6-hour night

On the night of December 22 the crew worked on `request` for **6 hours 21 minutes** with nobody watching.

| | Before | After |
|---|---|---|
| Failing tests | 34 | 2 |
| Passing tests | 1,476 | 1,592 |
| Code covered by tests | 90.6% | 92.8% |

- **12 fixes merged.** Each one passed SonarQube's quality gate first.
- **2 jobs left alone** on purpose: the weak hash SonarQube flags there is required by HTTP Digest and OAuth 1.0.
- **3 jobs ran out of time.** One of them, the tunnel tests, was cured by another fix before morning. Updating tape and 2 form-data tests still need a person.
- GitHub stops one step after 330 minutes, so the night moved to a second machine by itself. The log says `resumed at job 15 of 24, 107 steps skipped`.

Proof: [the full log with timestamps](runs/2026-12-22T18-12-20Z.jsonl), [the morning report](reports/51200456566/morning-2026-12-22.md), run [part 1](https://github.com/Swastikkkkk/lazarus/actions/runs/51132489800) (GitHub marks it failed because it hit that time limit) and [part 2](https://github.com/Swastikkkkk/lazarus/actions/runs/51200456566). The night ran with `push_patient=false`, so the fixes are in the git bundle next to the report, and their code is [on the site](https://lazarus-nightshift.vercel.app/nights/2026-12-22T18-12-20Z).

## The crew

| Agent | Job |
|---|---|
| Triage | Admits the patient: runs the install and tests on current Node, reads `npm audit`, outdated deps and SonarQube issues, and records the vitals. |
| Planner | Turns the vitals into an ordered treatment plan: get the build green first, then security, then dependencies, tests and code smells. |
| Surgeon (Tirion) | Takes one job at a time and fixes it on its own branch, with SonarQube checks (Vortex) running while it writes. |
| Verifier | Reruns the build and tests, then waits for SonarQube's quality gate. Only a green gate gets merged. A fail goes back to the Surgeon, at most twice, then it's marked for a human. |
| Night Nurse | Keeps the chart: a timestamped log of every step, and the morning report. |

The agents run on [Omega](https://github.com/future-agi/omega). The code in this repo is written with [Tirion](https://www.tirioncode.com/).

Triage, Planner and Nurse each think with a model through Omega (NVIDIA's free endpoint, `LAZARUS_AGENT_MODEL`), and every answer is checked against the real data before it's used. If the model is down or wrong, the agent falls back to plain rules and says so in the log. The Surgeon runs Tirion on Nemotron.

## How one job gets merged

1. The Planner writes a job with a done condition a machine can check, like `npm audit reports no advisories for braces`. Jobs that share one fix (several advisories cleared by the same upgrade) become one job.
2. Before the Surgeon starts, the night checks whether the condition already holds on the patient. If an earlier job already fixed it, the job is marked done and no Tirion time is spent.
3. Tirion makes the change on the job's branch. Nothing else touches the patient's code.
4. The Verifier reruns the build and tests and compares failing tests by name with the baseline, so a test that was already broken doesn't block a fix and a newly broken one always does. If fewer assertions ran than before, the result is rejected: a crashed test run never counts as a fix.
5. The Sonar gate scans the job. On SonarQube Cloud's free plan only the main branch has a quality gate, so Lazarus scans each job as the main branch with its own version (`<run>-<job>-a<attempt>`) and reads the gate for that exact analysis. If the gate fails, it scans the untouched branch again so main's state is restored.
6. A green gate merges. A fail goes back to the Surgeon with the reasons. After two tries the other jobs go first, then it gets one last try, and only then is it marked for a human.
7. Failing tests are split into one job per test file. A job that fixes 8 of 10 merges as "partly fixed: 8 of 10", everywhere it is shown, and the next round plans the 2 that are left.
8. When repairs run out, the crew writes tests for library lines that no test runs. Those jobs may only touch test files, and must cover new lines with new passing assertions.

## Your team sees the night where it already works

Lazarus doesn't ask anyone to learn a new tool. The night shows up in the ones a team already uses:

| Where | What you see |
|---|---|
| **Jira** | Omega plans the jobs, and each becomes a ticket with a plain name, like "Upgrade tape safely" or "Get the test suite passing". The ticket is assigned to whoever holds it: Tirion while the fix is written, SonarQube at the gate, Omega when it merges, and you only if the crew gets stuck. It moves on its own through To Do, In Progress, Gate, and then Done, No safe fix or Needs a person. |
| **GitHub** | Every ticket opens an issue on this repo that explains the job, linked both ways. Each move adds a comment, Done closes it, and Needs a person labels it. |
| **Slack and Discord** | One short line per new ticket and per move, like `✅ Upgrade uuid safely · merged · KAN-34`, with links to the issue and the ticket. In the morning, a short card with buttons: Watch your night, Report, Tickets, See everything. `/lazarus status`, `report`, `goodnight 6` and `wakeup` work from both. |
| **The Comeback** | The night played back as a short story with a voice, on [the website](https://lazarus-nightshift.vercel.app/comeback). Every card opens the real fix, log or ticket behind it. |
| **The morning report** | An ICU-style monitor of the night, what merged, what needs you, and Future AGI checks of the report's own claims against the night's log. |

You can set it up with your own accounts in about 45 minutes: [docs/SETUP.md](docs/SETUP.md).

## Run it

The night runs as a GitHub Actions workflow (`.github/workflows/night.yml`), on a GitHub runner or a self-hosted one.

Secrets: `NVIDIA_API_KEY` (free, for Tirion and the agents) and `SONAR_TOKEN`. The SonarQube organization is set in the workflow (`SONAR_ORGANIZATION`).

Inputs worth knowing:

| Input | What it does |
|---|---|
| `target_repo_url`, `target_branch` | The patient. Lazarus never hardcodes it. |
| `sonar_project_key` | The patient's SonarQube Cloud project. |
| `max_jobs`, `minutes`, `surgeon_minutes` | The night's budget. |
| `plan_concerns` | Which kinds of job to plan, like `security,deps`. |
| `push_patient` | `false` for a dry run that merges only in the night's checkout. |
| `fresh` | Set aside saved state and start a new night. Otherwise a rerun resumes where it stopped. |

The night writes its log to `runs/` and the morning report to `reports/<run id>/`, and commits both back to this repo.

Code changes in this repo go through `.github/workflows/tirion.yml`: one prompt from `tirion/prompts/`, run by Tirion on the first free model that answers (Nemotron, GLM, Qwen, Kimi, MiniMax), with its full session log committed to `tirion/logs/`. Every prompt and its outcome is listed in [docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md).

## Night budgets

These environment variables shape a night:

- `NIGHT_MAX_HOURS`: stop starting new jobs once the night has run this many hours (default 6).
- `NIGHT_MAX_JOBS`: stop starting new jobs once this many jobs have been attempted (default 60).
- `LAZARUS_SURGEON_TIMEOUT_MINUTES`: time limit for one Surgeon try, in minutes (default 90). It must be a positive number; an invalid value stops the night before the first job starts.
- `LAZARUS_ALLOWED_PATHS`: comma-separated path prefixes the codegen policy allows on the patient; unset means "tracked at the job's base commit, or new files in directories that already held tracked files".
- `LAZARUS_PATIENT_INSTALL_COMMAND`: shell-free install command line for the patient checkout (for example `npm install --legacy-peer-deps --no-audit --no-fund`); unset runs `npm ci` with a lockfile, `npm install` without.
- `LAZARUS_PLAN_CONCERNS`: comma list of concerns the planner keeps (build, tests, security, deps, smells, bugs, coverage); unset plans every concern the vitals call for.
- `LAZARUS_SONAR_GATE_MODE`: `branch` (default, for paid plans with branch analysis) or `main` (for the free plan, as described above). The night workflow uses `main`.

## Crash safe

Every finished step is saved to disk before the next one starts. Kill the process at any point and restart it: it picks up at the job it was on ("resumed at job 23 of 60"), and nothing that already passed is redone.

One night writes one log, `runs/<start>.jsonl`, also across restarts and runners. Each restart adds a `night.resumed` line that states how many seconds the crew was down.

### Pull the plug yourself

1. Copy `.env.example` to `.env` and fill it in (see [docs/SETUP.md](docs/SETUP.md)). Set `LAZARUS_RUN_ID=plug-test`, so both starts belong to one night.
2. Start it: `npm ci && npm run build && set -a && . ./.env && set +a && npm run night`
3. When the log shows `surgeon.started`, press Ctrl+C or close the terminal.
4. Run the same command again. The log goes on in the same file with `night.resumed`, and finished jobs are not run again.

On GitHub: cancel a running `night` workflow, then start it again with `prev_run` and `night_id` set to the cancelled run's id.

## The morning report

A hospital-style chart for the repo: build red to green, coverage before and after, SonarQube issues before and after, CVEs closed, and what still needs a human. Every number links to its proof (the commit, the test run, the SonarQube analysis).

## Status

Built for the WeMakeDevs Night Shift hackathon (Dec 17 to 23, 2026). See [docs/PLAN.md](docs/PLAN.md).

Some of the runs on [our fork of request](https://github.com/Swastikkkkk/request). Every log is in [runs/](runs):

| Night | Time | Merged through the Sonar gate | Needs a human | Report |
|---|---|---|---|---|
| **The 6-hour night, Dec 22** | **6.4 h** | **12** | 3, plus 2 correctly left as no safe fix | [morning report](reports/51200456566/morning-2026-12-22.md) |
| 2 | 43 min | 2 (karma, braces) | 1 | [morning report](reports/50186106401/morning-2026-12-17.md) |
| 3 | 22 min | 2 (karma-phantomjs-launcher, taper) | 1 | [morning report](reports/50201848233/morning-2026-12-18.md) |
| 4 | 37 min | 2 (nyc, taper) | 1 | [morning report](reports/50207681896/morning-2026-12-18.md) |
| Night of Dec 21 (planned for 6 h, stopped early) | 4.9 h | 1 (uuid) | 2, plus 2 correctly left as no safe fix | [morning report](reports/50917252223/morning-2026-12-21.md) |
| Test night 1, Dec 22 | 0.6 h | 0 | 1, plus 2 correctly left as no safe fix | [morning report](reports/51030467705/) |
| Test night 2, Dec 22 | 0.5 h | 1 (16 of 20 tunnel tests), 1 already done by that fix | 1 | [morning report](reports/51045079602/) |
| Pull the plug, Dec 22 | 1.2 h, killed and resumed | 2 (tunnel tests, agentOptions tests), 1 already done | 0 | [morning report](reports/51064787286/) |

In the pull-the-plug night the patient went from 34 failing tests to 6. The night was cancelled in the middle of a job and started again on a new machine; the log shows `night.resumed` with 497 seconds of downtime, and the same job then merged ([log](runs/2026-12-22T12-56-35Z.jsonl)). These nights ran with `push_patient=false`, so the fixes are in the git bundle next to each report.

Night 3 cut npm audit findings on the patient from 72 to 63. Each "needs a human" in nights 2 to 4 traced back to a Lazarus bug (an old Tirion result reused, a policy false alarm), and each was fixed by a Tirion prompt the same morning.

## Tools used

- Tirion (Sonar): writes the code in this repo and the fixes on the patient. It runs on free models: Qwen and Nemotron on NVIDIA's endpoint, gpt-oss on Groq as a backup.
- Omega (Future AGI): runs the agents and traces every agent call.
- SonarQube Cloud: quality gate for this repo and for every fix on the patient.
- Future AGI evaluation SDK: checks each morning report against the night's log.
- Jira, GitHub issues, Slack and Discord: where the team follows the night.

Other AI tools besides Tirion: Claude (Anthropic) helped plan the work, write the Tirion prompts, the GitHub workflows and the docs, and review what Tirion wrote. It also built the [website](https://github.com/Swastikkkkk/lazarus-site) and the demo video, whose voice is the open Kokoro model. The TypeScript in `src/` and `test/` is written by Tirion; every run's log is in `tirion/logs/`.

## License

Apache-2.0
