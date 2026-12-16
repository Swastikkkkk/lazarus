# Lazarus build plan

## The patient

[request/request](https://github.com/request/request): 25k stars, Apache-2.0, deprecated Feb 2020, last real merge Nov 2018, still around 14M npm downloads a week. We revive our fork, `Swastikkkkk/request`. Nothing is sent upstream.

What a night has to work through (to be measured by Triage on night 1, not assumed):
- install and test suite on current Node (22 LTS)
- `npm audit` findings in its old deps (`tough-cookie`, `form-data`, `har-validator`, `uuid` 3.x and friends)
- outdated or deprecated dependencies
- SonarQube issues, security hotspots and coverage on the fork
- 100+ open issues upstream that can feed real bug-fix jobs

## The crew (Omega)

```
Triage -> Planner -> [ for each job: Surgeon (Tirion) -> Verifier -> Gate (SonarQube) -> Merge ] -> Night Nurse
```

| Agent | Built as | Model |
|---|---|---|
| Triage | Omega tool steps: `npm ci`, `npm test`, `npm audit --json`, `npm outdated --json`, SonarQube web API | none |
| Planner | Omega agent step that orders the jobs, with a fixed rule order as fallback | free model (Gemini free tier or Ollama) |
| Surgeon | Omega `SubagentSupervisor` running `tirion --prompt` headless in a git worktree, `inheritEnv: false`, Vortex env only | Tirion (GitHub Copilot) |
| Verifier | Omega tool steps: tests + coverage on the job branch | none |
| Gate | Push branch, run SonarQube analysis, read the quality gate from the web API | none |
| Night Nurse | Log writer + morning report generator | none, or one small model call for the summary line |

Every code change on the patient goes through Tirion, and nothing is merged into the fork's main branch until the SonarQube gate passes. A job that fails the gate goes back to Tirion with the Sonar issues, at most twice, then it's tagged `needs-human`.

## Crash safety (pull-the-plug test)

- Night state: `runs/state/night.json`, written with write-then-rename after every step.
- Each job runs as its own Omega workflow with checkpoints saved to disk (cookbook recipe 39), so a kill mid-job resumes at the step it was on.
- Tirion sessions are recorded in a `FileSubagentSessionStore` (recipe 52). A succeeded session is never relaunched.
- Side effects are idempotent: branch `lazarus/job-<id>`, merge checks whether the commit is already on main.
- On start, Lazarus reads the state and logs `resumed at job N of M, K steps skipped`.

## The log

`runs/<YYYY-MM-DD>/log.jsonl`, one line per event:

```json
{"ts":"2026-12-19T21:04:11.532Z","agent":"surgeon","event":"job.started","job":"J07","detail":{"title":"Replace tough-cookie 2.x"}}
```

Events: `night.started`, `night.resumed`, `triage.vitals`, `plan.ready`, `job.started`, `tirion.finished`, `tests.result`, `gate.result`, `job.merged`, `job.rejected`, `job.needs_human`, `night.finished`. A script turns it into a readable timeline for the submission.

## Morning report (the patient chart)

`runs/<date>/report.md` and `report.html`:

- Admitted / discharged times, hours on shift, restarts survived
- Vitals before and after: build, tests passing, coverage, Sonar bugs, vulnerabilities, hotspots, code smells, `npm audit` count, outdated deps
- Treatment log: each merged job with commit link, Tirion session id and gate link
- Complications: rejected fixes and crashes, listed first and honestly
- Needs a doctor: what a human should look at

## Two SonarQube projects

1. `lazarus` (this repo): must pass the event's quality gate on main. CI runs tests with coverage and the SonarQube scan.
2. `request` fork (the patient): the night's before/after numbers and the per-job gate.

## Where things run

- Tirion: Swastik's laptop, signed in with GitHub Copilot, headless (`tirion --prompt`).
- Omega crew: same laptop, Node 22.18+, plugged in, sleep off.
- Free models only.

## Build order (one Tirion prompt per step, logged in docs/TIRION_PROMPTS.md)

1. Scaffold: TypeScript project, state store, JSONL logger, tests, CI with coverage + SonarQube scan
2. Triage agent: vitals for the patient
3. Planner: vitals to ordered job list
4. Surgeon: Tirion as a supervised Omega subagent in a worktree
5. Verifier + Gate: tests, SonarQube gate, merge
6. Night runner: the main loop, resume, budgets
7. Night Nurse: morning report + timeline script
8. Tests and coverage until this repo's gate is green

## SonarQube Cloud facts (checked Dec 17)

- Organization `swastikkkkk`, projects `Swastikkkkk_lazarus` and `Swastikkkkk_request`.
- The only gate in the org is the built-in "Sonar way": on new code, A ratings for security, reliability and maintainability, coverage at least 80%, duplication at most 3%, all security hotspots reviewed.
- Coverage only counts if CI sends an lcov report, so this repo uses the GitHub Actions scanner (automatic analysis must be turned off for CI analysis to run).
