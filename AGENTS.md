# AGENTS.md

Working guide for any coding agent (Tirion or another) that touches this repo. Read this first, then `tirion/RULES.md`. For the full story of the project, read [BIBLE.md](BIBLE.md).

## What this repo is

Lazarus is a night crew of AI agents that revives an abandoned open-source repo while its owner sleeps. The patient is our fork of `request`, [Swastikkkkk/request](https://github.com/Swastikkkkk/request) (branch `master`). The crew runs on Omega, every code change is written by Tirion, and nothing is merged into the patient until the SonarQube quality gate passes.

## Who writes what

- All TypeScript in `src/` and `test/`, and the handover video project in `video/`, are written by Tirion through `.github/workflows/tirion.yml`. One prompt file per change in `tirion/prompts/`, numbered in order.
- Hand-written: `.github/workflows/`, `docs/`, `tirion/prompts/`, `tirion/RULES.md`, `README.md`, `AGENTS.md`, `BIBLE.md`.
- Commit straight to `main`. No pull requests on our own repos.
- Commits carry no AI attribution: no `Co-Authored-By`, no "Generated with", no "Claude".

## How a code change is made

1. Write `tirion/prompts/NN-short-name.md` with the next free number. Say what to change, which files, and what tests prove it. Keep one concern per prompt.
2. Push it to `main` (this starts `tirion.yml`), or run `gh workflow run tirion.yml -f prompt=NN-short-name.md`. On another branch add `--ref <branch>`: the workflow pulls and pushes the branch it ran on.
3. The workflow prepends `tirion/RULES.md`, picks the first NVIDIA model that answers (Nemotron, GLM, Qwen, Kimi, MiniMax, in that order), runs `tirion --prompt` headless with a 3000 s limit per model, builds and tests the result itself, hands failures back to Tirion once, and commits it as `tirion: <prompt name>`. A failed model leaves nothing behind for the next one. Run at most two prompts at a time: the free endpoints throttle.
4. Logs land in `tirion/logs/`: status JSON, final answer, gzipped JSONL event stream, stderr tail.
5. Check the result yourself before calling it done: `npx tsc --noEmit`, `npm test`, `npm run test:coverage`, a read of the diff, and the `ci` run on that commit.
6. Add a row to [docs/TIRION_PROMPTS.md](docs/TIRION_PROMPTS.md) with the model, commit, test count and coverage.

## Standing rules for code (from tirion/RULES.md and docs/UPGRADE.md)

- Scope: only `src/`, `test/`, `video/`, `package.json`, `tsconfig.json`, `vitest.config.ts`.
- Never touch `.github/`, `tirion/`, `docs/`, `.gitignore`, `workspace/` or `runs/` from a Tirion run.
- No `NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `istanbul ignore`, `v8 ignore`, `@coverage`.
- No new exclusions in `tsconfig.json`, `vitest.config.ts` or `sonar-project.properties`.
- No skipped, `.only` or deleted tests, and no weakened assertions.
- Unit tests use mocks and fakes only: no network, no real GitHub, SonarQube or NVIDIA calls, no real push.
- No secrets in any file. Secrets live only in GitHub Actions secrets (see below).
- Patient jobs: at most 400 changed lines per job, and the codegen policy (`src/policy/codegen-policy.ts`) rejects anything outside the job's allowed paths.

## Commands

| Command | What it does |
|---|---|
| `npm ci` | Install (Node 22 or later) |
| `npm run build` | `tsc` to `dist/` |
| `npm test` | `vitest run` |
| `npm run test:coverage` | Tests with v8 coverage and lcov to `coverage/` |
| `npm run night` | `node dist/cli.js`, one night |
| `npm run report` | `node dist/cli-report.js`, morning report from a run log |

Coverage thresholds in `vitest.config.ts`: 80% lines overall, 85% for `src/nurse/**`, 90% lines and branches for `src/agents/planner-agent.ts`. Main sits at about 97.4% lines with 1,765 tests.

## Layout

| Path | What's there |
|---|---|
| `src/night.ts` | The night loop: triage, plan, then per job Surgeon, policy, Verifier, Gate, merge; budgets and resume |
| `src/agents/` | `triage.ts` + `triage-agent.ts`, `planner.ts` (rules) + `planner-agent.ts` (Omega), `surgeon.ts` (Tirion), `verifier.ts`, `gate.ts` (SonarQube) |
| `src/nurse/` | Morning report: chart, vitals, timeline, markdown, html, proof links, Omega summary agent |
| `src/handover/` | Plain summary and the Discord post |
| `src/policy/codegen-policy.ts` | Checks on what Tirion wrote |
| `src/memory/` | Lessons from past nights in omega-memory, and findings with no safe fix (`runs/memory/`; store keys are never committed) |
| `src/state/checkpoint-store.ts` | Crash-safe state, write then rename |
| `src/log/jsonl-logger.ts` | One JSON line per event |
| `src/tracing.ts`, `src/config.ts`, `src/cli.ts`, `src/cli-report.ts` | Tracing, env config, entry points |
| `test/` | Vitest tests |
| `video/` | Remotion handover video (its own package.json, built from inside `video/`) |
| `runs/` | Night logs (`<timestamp>.jsonl`, `.log`, state), committed by the night workflow |
| `reports/<run id>/` | Morning reports (`.md`, `.html`, `.txt`) |
| `tirion/` | Prompts, rules, logs |
| `docs/` | Plan, upgrade notes, prompt log |

## Workflows

| Workflow | Trigger | Job |
|---|---|---|
| `ci.yml` | every push, PR, dispatch | Build, tests with coverage, SonarQube scan and gate for this repo |
| `tirion.yml` | push to `tirion/prompts/**` on main, or dispatch with `prompt` | Runs one Tirion prompt and commits it |
| `night.yml` | dispatch | One night on any patient (inputs below) |
| `kickoff.yml` | dispatch only (the cron was removed) | Starts `night.yml` with the 6-hour settings |
| `patient-baseline.yml` | dispatch | Baseline tests and Sonar scan on the patient |
| `salvage.yml` | dispatch | Bundles merges left on a self-hosted runner's workspace |
| `handover-video.yml` | dispatch | Renders the Remotion video |
| `email-test.yml` | dispatch | Tests the email step (skips while no Gmail secret is set) |

`night.yml` inputs: `target_repo_url`, `target_branch`, `sonar_project_key`, `push_patient`, `runner`, `minutes`, `max_jobs`, `surgeon_minutes`, `test_command`, `fresh`, `plan_concerns`, `install_command`, `sonar_sources`, `sonar_tests`.

Do not dispatch `night.yml` or `kickoff.yml`, or push to `main` in a way that changes `.github/workflows/night.yml`, while a night is running, unless the owner says so. A night commits its logs at the end with `git pull --rebase`, so docs-only commits are safe.

## Secrets (names only)

`NVIDIA_API_KEY`, `NVIDIA_API_KEY_2`, `GROQ_API_KEY`, `SLACK_WEBHOOK_URL`, `SONAR_TOKEN`, `DISCORD_WEBHOOK_URL`, `DISCORD_BOT_TOKEN`, `DISCORD_CHANNEL_ID`, `GMAIL_APP_PASSWORD` (not set; email is off). Never print, log, copy or commit a value. The night workflow runs a secret scan on its files before upload.

## Before you say done

- The change is in the repo, the Tirion log shows it, and the GitHub run is green.
- `tsc` is clean, tests pass, coverage did not drop.
- Nothing is marked done from a plan.
