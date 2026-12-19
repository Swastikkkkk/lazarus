# The Lazarus Bible

Everything about Lazarus in one place: what it is, why, how it works, how it was built, where every piece lives, and what is still open. Facts here were checked against the repo, the GitHub Actions runs and the event emails on Dec 18, 2026. If something changes, fix it here.

For the short working rules for a coding agent, see [AGENTS.md](AGENTS.md).

---

## 1. The one-line pitch

**Your company runs on code nobody maintains. Lazarus brings it back overnight.**

A crew of AI agents takes an abandoned repo at bedtime. By morning it builds on current Node, its vulnerable dependencies are replaced, and SonarQube shows the drop in issues. Every change is written by Tirion and nothing is merged until the SonarQube gate passes.

## 2. The hackathon

| | |
|---|---|
| Event | WeMakeDevs **Night Shift**, the last WeMakeDevs hackathon of 2026 |
| Page | https://wemakedevs.org/hackathons/nightshift |
| Challenge and starter prompt | https://wemakedevs.org/hackathons/nightshift#challenge |
| Resources (setup guides, Discord invite) | https://wemakedevs.org/hackathons/nightshift/resources |
| Dates | Online, Dec 17, 12:01 AM IST to Dec 23, 11:59 PM IST |
| Sponsors | Sonar and Future AGI |
| Team | Swastik Dutt (team leader), [github.com/Swastikkkkk](https://github.com/Swastikkkkk) |
| Help | WeMakeDevs Discord, Tirion and Omega help channels: https://discord.gg/wemakedevs |

The brief: build AI agents that do a job you keep putting off, built with Tirion, run on Omega, with the repo connected to SonarQube Cloud, then run them for six hours unattended.

**What to submit by Dec 23, 11:59 PM IST** (from the "You're in" email of Dec 16):
- The repo (public)
- The SonarQube Cloud project link, with a **passing quality gate on main**
- The run log
- A demo video
- A short feedback form on Tirion and Omega

Rules noted from the event page: faked logs, staged demos and recycled projects disqualify. The quality gate is the event's (the org only has the built-in "Sonar way").

**Prizes** (from the Dec 18 "Night Shift is LIVE" email): $3,500 in cash prizes, AirPods 5 for every member of the team with the best morning report, an Apple HomeView draw for starring Omega on GitHub, and a Keychron keyboard for the best social post.

**Social post bonus:** post on both X and LinkedIn, say it's for Night Shift, tag all three in both posts, add both links in the submission. Posts must be up before submissions close.
- X: [@SonarSource](https://x.com/SonarSource), [@FutureAGI_](https://x.com/FutureAGI_), [@WeMakeDevs](https://x.com/WeMakeDevs)
- LinkedIn: [Sonar](https://www.linkedin.com/company/sonarsource/), [Future AGI](https://www.linkedin.com/company/futureagi/), [WeMakeDevs](https://www.linkedin.com/company/wemakedevs)

Vortex (Tirion's live SonarQube checks) is no longer required: the Dec 18 email says to connect the public repo straight to SonarQube Cloud.

## 3. The three sponsor tools

| Tool | What it is | Links | How Lazarus uses it |
|---|---|---|---|
| **Tirion** (Sonar) | Coding agent, CLI and desktop app | https://www.tirioncode.com, docs https://www.tirioncode.com/docs/, installer https://github.com/tirioncode/tirion | Writes every line of Lazarus (`tirion.yml`) and every fix on the patient (the Surgeon), headless with `tirion --prompt` |
| **Omega** (Future AGI) | Agent framework and runtime (`@future-agi/omega-*`) | https://github.com/future-agi/omega, [quickstart](https://github.com/future-agi/omega/blob/main/docs/public-docs/get-started/quickstart.md), [cookbook](https://github.com/future-agi/omega/blob/main/examples/cookbook/README.md) | Triage, Planner and Nurse agents (`omega-sdk` agent, runAgent, tool, traced), checkpoints, Tirion as a supervised subagent, lessons in `omega-memory` |
| **SonarQube Cloud** | Code quality and security scanning | https://sonarcloud.io, signup https://www.sonarsource.com/products/sonarqube/cloud/signup-free/ | Gate on this repo's CI, and the gate every patient fix must pass before merge |

## 4. Every link

### Repos

| Repo | Visibility | What |
|---|---|---|
| https://github.com/Swastikkkkk/lazarus | public | This repo: the crew, workflows, logs, reports |
| https://github.com/Swastikkkkk/request | public | The patient: our fork of request, branch `master` |
| https://github.com/request/request | public (upstream, deprecated) | The original library. Nothing is sent upstream |
| https://github.com/Swastikkkkk/lazarus-site | private | Code for the showcase site |

### Live and dashboards

| Link | What |
|---|---|
| https://lazarus-nightshift.vercel.app | Showcase site. Reads `runs/` from GitHub every 5 minutes; `/nights` lists the nights |
| https://sonarcloud.io/dashboard?id=Swastikkkkk_lazarus | SonarQube project for this repo. **Private for now** (shows "not found" unless you're added). Must be made public and green on main before submission |
| https://sonarcloud.io/dashboard?id=Swastikkkkk_request | SonarQube project for the patient (public) |
| https://github.com/Swastikkkkk/lazarus/actions | All workflow runs |
| https://github.com/Swastikkkkk/lazarus/actions/workflows/night.yml | Every night |
| https://github.com/Swastikkkkk/lazarus/actions/workflows/tirion.yml | Every Tirion build |
| https://github.com/Swastikkkkk/lazarus/actions/workflows/ci.yml | CI and the Sonar gate for this repo |

### Discord

- Morning reports go to our own Discord server **Lazarus Night Shift**, channel `#general`, through a webhook named "Lazarus" (secret `DISCORD_WEBHOOK_URL`). Ask Swastik for an invite.
- Event Discord: https://discord.gg/wemakedevs

### Docs in this repo

- [README.md](README.md): pitch, crew, merge flow, inputs, budgets, dry-run results
- [AGENTS.md](AGENTS.md): working guide for coding agents
- [docs/PLAN.md](docs/PLAN.md): original build plan, log format, report design, SonarQube facts
- [docs/UPGRADE.md](docs/UPGRADE.md): codegen policy, Omega agents, lessons, per-job Sonar values
- [docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md): every Tirion prompt and its result
- [tirion/README.md](tirion/README.md), [tirion/RULES.md](tirion/RULES.md): how Tirion builds the repo, and the rules it gets first
- [.env.example](.env.example): variable names for a local run (no values)
- [LICENSE](LICENSE): Apache-2.0

### Friend briefs (outside the repo)

Two briefs for teammates and friends were written in the project files: `friends-brief.md` (what Lazarus is and how to help) and `friends-pipeline-brief.md` (how the pipeline works, the CI gate, how to check coverage with `npx vitest run --coverage`). They use the links above. A 44.6 s sample handover video is in [samples/handover-sample.mp4](samples/handover-sample.mp4); the video idea was dropped on Dec 18 in favour of the plain summary and Discord.

## 5. The patient: request

- [request/request](https://github.com/request/request): about 25k stars, Apache-2.0, deprecated Feb 2020, last real merge Nov 2018, around 14M npm downloads a week, 100+ open issues.
- Why it: very famous, still used everywhere, nobody maintains it. Picked over requests-html, bower and phantomjs (checked Dec 16).
- Our fork [Swastikkkkk/request](https://github.com/Swastikkkkk/request), branch `master`. Nights run with `push_patient=false`, so merges land in the night's checkout and in a git bundle under `reports/<run id>/patient-master.bundle` (with a `patient-master-commits.txt` list). On Dec 19 the 6-hour run's 22 merges (47 commits) were pushed from that bundle to the fork's `master`, which moved from the 2020 upstream commit `3c0cddc` to `a35c399`.
- Baseline (patient-baseline run 50130932514): 1511 tests, 34 already failing on Node 22, lcov found, Sonar gate passed on `master`.
- Vitals at the start of the 6-hour run (Triage): 34 of 1511 tests failing, npm audit 11 critical, 24 high, 30 moderate, 17 outdated packages, Sonar coverage 90.6%.
- Sonar coverage jumped from 36.3% to 90.6% after the `tests/` folder was marked as test code (`sonar_tests=tests`, approved Dec 18), because tests had been counted as uncovered source.

## 6. How it works

### The crew

```
Triage -> Planner -> [ for each job: Surgeon (Tirion) -> policy -> Verifier -> Gate (SonarQube) -> Merge ] -> Night Nurse -> Discord
```

| Agent | Code | Job |
|---|---|---|
| Triage | `src/agents/triage.ts`, `triage-agent.ts` | Installs and tests the patient on current Node, reads `npm audit`, `npm outdated` and SonarQube issues. An Omega agent writes the diagnosis; it's checked against the raw data before use |
| Planner | `src/agents/planner.ts`, `planner-agent.ts` | Omega agent orders the jobs (build, security, deps, tests, smells, bugs) with a machine-checkable done condition each. Falls back to fixed rules if the model is down or wrong, and logs which ran. Retries on a fallback model |
| Surgeon | `src/agents/surgeon.ts` | Runs Tirion headless on the job's own branch in a git worktree. Switches model when Tirion goes silent (prompt 85) |
| Codegen policy | `src/policy/codegen-policy.ts` | Rejects out-of-scope files, suppressions, exclusions, skipped tests, secret-shaped strings, AI attribution, diffs over 400 lines |
| Verifier | `src/agents/verifier.ts` | Reinstalls, reruns the patient's tests, compares failing test names with the baseline, retries once |
| Gate | `src/agents/gate.ts` | SonarQube scan of the job and its quality gate. On the free plan only main has a gate, so each job is scanned as main with version `<run>-<job>-a<attempt>`, then main is restored if it fails |
| Night Nurse | `src/nurse/` | Log, morning report (md, html, txt), Omega summary agent, proof links |
| Handover | `src/handover/` | Plain summary and the Discord post |

A job that fails goes back to the Surgeon with the reasons, at most twice, then it's marked `needs_human`. Before a job starts, the night checks whether its done condition already holds and skips it if so.

### Crash safety

Every finished step is saved (write then rename) before the next starts. A killed night resumes at the job it was on. The pull-the-plug test passed on Dec 18: run 50128744963 was cancelled mid-job and the rerun 50133235421 logged "resumed at job 1 of 23, 9 steps skipped" (`runs/2026-12-17T19-07-14Z.jsonl`).

### Models

Free models on NVIDIA's OpenAI-compatible endpoint (`NVIDIA_API_KEY`). Lineup: `nvidia/nemotron-3-ultra-550b-a55b`, `z-ai/glm-5.3-flash`, `qwen/qwen4-35b-a3b`, `moonshotai/kimi-k3.1-pro`, `minimaxai/minimax-m3.1-flash`. The night pings each and passes the fastest to Tirion and the agents (`LAZARUS_AGENT_MODEL`, fallback `LAZARUS_AGENT_FALLBACK_MODEL`, list `LAZARUS_SURGEON_MODELS`).

Three keys since Dec 19: `NVIDIA_API_KEY`, a second NVIDIA key `NVIDIA_API_KEY_2`, and Groq's free OpenAI-compatible API (`GROQ_API_KEY`, models such as `openai/gpt-oss-120b`). `tirion/settings.toml` has a provider profile for each (`nvidia`, `nvidia2`, `groq`). `tirion.yml` pings every key and model and tries them in order (preferred NVIDIA key first, input `prefer_key`, then the other, then Groq), so two prompts can run side by side on different keys. `night.yml` takes input `nvidia_key` and falls back to the other key when no model answers.

Why NVIDIA: GitHub Copilot (free tier) couldn't run Tirion headless, Swastik said no to Gemini, and a laptop Qwen on Ollama didn't fit 8 GB VRAM. The NVIDIA key lives only as a GitHub secret.

### A night, step by step (`night.yml`)

1. Checkout, install Lazarus, Tirion and sonar-scanner, set a git identity.
2. Start fresh if `fresh=true` (old state set aside, lessons kept).
3. Pick models that answer fast.
4. Run the night. Step timeout = `minutes`. `NIGHT_MAX_HOURS = (minutes - 12) / 60`. The night won't start a Surgeon try unless a full try plus `LAZARUS_VERIFY_MARGIN_MINUTES=8` still fits. `LAZARUS_SONAR_GATE_MODE=main`.
5. Morning report (Nurse plus Discord post). Runs even if the night failed.
6. Email the morning report: skips while `GMAIL_APP_PASSWORD` is unset (email was dropped on Dec 18) and can never fail the run.
7. Commit `runs/` and `reports/<run id>/` back to main (`git pull --rebase`), plus the patient bundle.
8. Secret scan of the night's files, then upload them as an artifact.

Job limit 360 minutes on GitHub-hosted runners, 1440 on self-hosted.

### The 6-hour settings (`kickoff.yml`)

`target_repo_url` request fork, `target_branch=master`, `sonar_project_key=Swastikkkkk_request`, `push_patient=false`, `runner=ubuntu-latest`, `minutes=345`, `surgeon_minutes=20`, `fresh=true`, `plan_concerns=build,security,deps,smells,bugs`, `sonar_sources=index.js,request.js,lib`, `sonar_tests=tests`. Dispatch only; the 2 AM cron was removed when the run started early.

### Budgets (environment)

`NIGHT_MAX_HOURS` (default 6), `NIGHT_MAX_JOBS` (60), `LAZARUS_SURGEON_TIMEOUT_MINUTES` (90), `LAZARUS_ALLOWED_PATHS`, `LAZARUS_PATIENT_INSTALL_COMMAND`, `LAZARUS_PATIENT_TEST_COMMAND`, `LAZARUS_PLAN_CONCERNS`, `LAZARUS_SONAR_SOURCES`, `LAZARUS_SONAR_TESTS`, `LAZARUS_SONAR_GATE_MODE`, `LAZARUS_VERIFY_MARGIN_MINUTES`, `OMEGA_MODEL_FIRST_BYTE_TIMEOUT_MS`.

### The log and the report

- `runs/<timestamp>.jsonl`: one line per event (`night.started`, `night.resumed`, `triage.vitals`, `plan.ready`, `job.started`, `tirion.finished`, `tests.result`, `gate.result`, `job.merged`, `job.rejected`, `job.needs_human`, `night.finished`, and more), plus a readable `.log`.
- `reports/<run id>/morning-<date>.md`, `.html`, `.txt`: before and after vitals, what was fixed, what went wrong, what needs a human, each with a link to its proof.

## 7. This repo

- TypeScript, Node 22+, ESM. Deps: `@future-agi/omega-core`, `omega-memory`, `omega-sdk`. Dev: TypeScript, Vitest with v8 coverage.
- Layout, commands, workflows and secrets: see [AGENTS.md](AGENTS.md).
- SonarQube: `sonar-project.properties` (`Swastikkkkk_lazarus`, org `swastikkkkk`, sources `src`, tests `test`, lcov from `coverage/`). Automatic analysis is off so CI analysis with coverage runs.
- On main as of Dec 19 morning: 885 tests, about 96% line coverage, tsc clean, CI and the Sonar gate green.
- Secrets (names only): `NVIDIA_API_KEY`, `NVIDIA_API_KEY_2`, `GROQ_API_KEY`, `SLACK_WEBHOOK_URL`, `SONAR_TOKEN`, `DISCORD_WEBHOOK_URL`, `DISCORD_BOT_TOKEN`, `DISCORD_CHANNEL_ID`, `GMAIL_APP_PASSWORD` (unset).

## 8. How it was built

Repo created Dec 16 (first commit `a19d96a`: README, license, plan, env template). The patient was picked and forked early on Dec 17 IST. From then on every code change was a numbered Tirion prompt run in GitHub Actions; prompts numbered 0 to 92 had landed on main by Dec 19 morning. The full list with commits, models, test counts and coverage is in [docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md).

Milestones:
- Prompts 0 to 13: smoke test, scaffold, Triage, Planner, Surgeon, Verifier, Gate, night loop, Nurse, first Sonar fixes.
- Prompts 14 to 27: codegen policy, Planner as an Omega agent calling a real model, lessons in omega-memory, per-job Sonar values, Omega tracing, patient-aware allowed paths, Verifier against the patient baseline.
- Prompts 29 to 47b: install in the job worktree, Triage and Nurse as Omega agents, JavaScript policy rules, the free-plan Sonar gate (main mode, restore on fail), failing tests compared by name, transitive security fixes, one job per shared fix.
- Prompts 48 to 59: re-measured vitals, session reuse only within a night, plain report text, Sonar source and test scope, no dependency downgrades, Planner fallback model, git never waits for input.
- Prompts 60 to 67: coverage tests, pushing line coverage to about 96%.
- Prompts 68 to 78: handover script, email digest, Discord post, the Remotion video (avatars, voice), plain-language summary.
- Prompts 79 to 86: keep finished work when Tirion stops early, real run_outcome reasons, fast path for dependency jobs, time-aware night, honest summary, Surgeon model switch on stall, "skipped for time" kept apart from "rejected".
- Prompts 87 to 92 (after the 6-hour run): a test that also fails on the base commit is treated as flaky, a quick Tirion failure moves to the next model, a try that uses its whole budget is named as a timeout, Tirion's own stop reason in the report, failures whose names can't be read are rejected, and the after vitals are always measured.
- Prompts 93 to 109 (Dec 19, toward zero critical and high warnings with no human): policy judges the whole job branch, audit vitals record severity, ranges, parents and whether a patched version exists, audit jobs planned by dependency chain, dependency jobs never reformat code, a 420 s first-answer wait, a second pass for needs-human jobs, Sonar issues split into one job per file, low or moderate warnings with only a downgrade fix left alone and listed, new Sonar issues fixed, and coverage back to 97.7% (1054 tests).

Things that broke and got fixed, in order: no git identity on the runner, policy using Lazarus paths on the patient, stale Tirion session reused, Sonar coverage counting tests as source, a git push hanging on a credential prompt, the self-hosted laptop runner losing contact after about 4 hours (run 50246563345), the 135-minute job limit killing a night mid-surgery (run 50289033592), a karma job chasing every advisory, and a 35-minute test run too short to start a job.

The original plan used a self-hosted runner on Swastik's laptop (WSL, runner `swastik2005`). After it dropped mid-run, nights moved to GitHub-hosted `ubuntu-latest`.

## 9. Nights so far

| Run | When (UTC) | Result |
|---|---|---|
| [50114027994](https://github.com/Swastikkkkk/lazarus/actions/runs/50114027994) | Dec 17 17:28 | First hosted dry run. Policy reject, no merge |
| [50133235421](https://github.com/Swastikkkkk/lazarus/actions/runs/50133235421) | Dec 17 19:02 | Pull-the-plug resume passed |
| [50186106401](https://github.com/Swastikkkkk/lazarus/actions/runs/50186106401) | Dec 17 23:45 | Night 2: karma and braces merged through the gate ([report](reports/50186106401/morning-2026-12-17.md)) |
| [50201848233](https://github.com/Swastikkkkk/lazarus/actions/runs/50201848233) | Dec 18 01:31 | Night 3: karma-phantomjs-launcher and taper merged, audit 72 to 63 ([report](reports/50201848233/morning-2026-12-18.md)) |
| [50207681896](https://github.com/Swastikkkkk/lazarus/actions/runs/50207681896) | Dec 18 02:13 | Night 4: nyc and taper merged ([report](reports/50207681896/morning-2026-12-18.md)) |
| [50230935169](https://github.com/Swastikkkkk/lazarus/actions/runs/50230935169) | Dec 18 05:16 | Sonar coverage 36.3% to 90.6% after marking tests; karma and nyc merged |
| [50246563345](https://github.com/Swastikkkkk/lazarus/actions/runs/50246563345) | Dec 18 07:15 | First 6-hour try on the laptop runner; runner lost contact after about 4 h |
| [50317736960](https://github.com/Swastikkkkk/lazarus/actions/runs/50317736960) | Dec 18 14:40 | Test run; first Discord post landed |
| [50335714714](https://github.com/Swastikkkkk/lazarus/actions/runs/50335714714) | Dec 18 16:15 | 3 of 3 merged (karma, taper, standard), audit warnings 72 to 46, 21 min ([report](reports/50335714714/)) |
| [50341737002](https://github.com/Swastikkkkk/lazarus/actions/runs/50341737002) | Dec 18 16:46 | 35-minute check: too short, job skipped for time |
| [50343617457](https://github.com/Swastikkkkk/lazarus/actions/runs/50343617457) | Dec 18 16:56 | 50-minute check: karma merged, karma-phantomjs-launcher needs a human (extract-zip advisory) ([report](reports/50343617457/)) |
| [50357761156](https://github.com/Swastikkkkk/lazarus/actions/runs/50357761156) | Dec 18 18:12 | **The official 6-hour run.** 11:44 PM to 5:01 AM IST, 5.3 hours on shift. 22 jobs merged through the gate, 9 already done by earlier fixes, 5 need a human, 1 not started for time. Discord post landed. Measured by hand on the merged code (the report skipped it, fixed in prompt 92): npm audit 72 to 40 (critical 11 to 7, high 24 to 6), outdated packages 17 to 3 ([report](reports/50357761156/)) |

Cancelled and failed runs are left in the Actions history as they happened.

## 10. Open items

- Done Dec 19: the 6-hour run's 22 merges are on the fork's `master` (`a35c399`). Two of them change patient tests: the form-data upgrade deletes a test whose own comment said to remove it after form-data changed, and the timing fix allows 1 ms of clock rounding in a flaky test.
- The 5 jobs that need a human from the 6-hour run: standard 17.1.2 (Tirion exited early twice), elliptic pin (no change), standard latest (the policy caught an eslint-disable and a diff over budget), tape (the policy caught a private key from a test fixture), Sonar code smells (every model stalled).
- Make the Lazarus SonarQube project public with a passing gate on main before submission (kept private on Swastik's word for now).
- Submission: repo, Sonar link, run log, demo video, feedback form, X and LinkedIn posts, star Omega.

## 11. Ground rules for anyone working on this

- Project code is written by Tirion only.
- Commit to main on our own repos, no PRs. No AI attribution in commits. Commits are authored as Swastik Dutt.
- No secrets in chat or files. Free tools only.
- Never weaken the Sonar gate: no suppressions, exclusions or skipped tests. Unit tests use mocks only. No faked logs.
- Nothing is done until it shows in the repo, the Tirion logs or the GitHub runs.
