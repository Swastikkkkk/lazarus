# How Lazarus works, in detail

The short version is in the [README](../README.md). This page has the rules, settings and other nights.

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

## Night budgets

These environment variables shape a night:

- `NIGHT_MAX_HOURS`: stop starting new jobs once the night has run this many hours (default 6).
- `NIGHT_MAX_JOBS`: stop starting new jobs once this many jobs have been attempted (default 60).
- `LAZARUS_SURGEON_TIMEOUT_MINUTES`: time limit for one Surgeon try, in minutes (default 90). It must be a positive number; an invalid value stops the night before the first job starts.
- `LAZARUS_ALLOWED_PATHS`: comma-separated path prefixes the codegen policy allows on the patient; unset means "tracked at the job's base commit, or new files in directories that already held tracked files".
- `LAZARUS_PATIENT_INSTALL_COMMAND`: shell-free install command line for the patient checkout (for example `npm install --legacy-peer-deps --no-audit --no-fund`); unset runs `npm ci` with a lockfile, `npm install` without.
- `LAZARUS_PLAN_CONCERNS`: comma list of concerns the planner keeps (build, tests, security, deps, smells, bugs, coverage); unset plans every concern the vitals call for.
- `LAZARUS_SONAR_GATE_MODE`: `branch` (default, for paid plans with branch analysis) or `main` (for the free plan, as described above). The night workflow uses `main`.

## Other nights

Some of the runs on [our fork of request](https://github.com/Swastikkkkk/request). Every log is in [runs/](../runs):

| Night | Time | Merged through the Sonar gate | Needs a human | Report |
|---|---|---|---|---|
| **The 6-hour night, Dec 22** | **6.4 h** | **12** | 3, plus 2 correctly left as no safe fix | [morning report](../reports/51200456566/morning-2026-12-22.md) |
| 2 | 43 min | 2 (karma, braces) | 1 | [morning report](../reports/50186106401/morning-2026-12-17.md) |
| 3 | 22 min | 2 (karma-phantomjs-launcher, taper) | 1 | [morning report](../reports/50201848233/morning-2026-12-18.md) |
| 4 | 37 min | 2 (nyc, taper) | 1 | [morning report](../reports/50207681896/morning-2026-12-18.md) |
| Night of Dec 21 (planned for 6 h, stopped early) | 4.9 h | 1 (uuid) | 2, plus 2 correctly left as no safe fix | [morning report](../reports/50917252223/morning-2026-12-21.md) |
| Test night 1, Dec 22 | 0.6 h | 0 | 1, plus 2 correctly left as no safe fix | [morning report](../reports/51030467705/) |
| Test night 2, Dec 22 | 0.5 h | 1 (16 of 20 tunnel tests), 1 already done by that fix | 1 | [morning report](../reports/51045079602/) |
| Pull the plug, Dec 22 | 1.2 h, killed and resumed | 2 (tunnel tests, agentOptions tests), 1 already done | 0 | [morning report](../reports/51064787286/) |

In the pull-the-plug night the patient went from 34 failing tests to 6. The night was cancelled in the middle of a job and started again on a new machine; the log shows `night.resumed` with 497 seconds of downtime, and the same job then merged ([log](../runs/2026-12-22T12-56-35Z.jsonl)). These nights ran with `push_patient=false`, so the fixes are in the git bundle next to each report.

Night 3 cut npm audit findings on the patient from 72 to 63. Each "needs a human" in nights 2 to 4 traced back to a Lazarus bug (an old Tirion result reused, a policy false alarm), and each was fixed by a Tirion prompt the same morning.
