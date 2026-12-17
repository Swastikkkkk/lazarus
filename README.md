# Lazarus

**Your company runs on code nobody maintains. Lazarus brings it back overnight.**

`request` was the HTTP library for Node.js. It was deprecated in February 2020, and its last real change was merged in 2018. It still gets around 14 million downloads a week. That's a big part of the JavaScript world running on code nobody looks after: a build that no longer passes on current Node, dependencies with known CVEs, and over a hundred issues that will never get an answer.

Every company has its own version of this: the internal service nobody touched in years, the library everyone depends on and nobody owns.

Lazarus is a night crew of AI agents. You point it at an abandoned repo before you go to bed. By morning the patient builds again on current Node, its vulnerable dependencies are replaced, it has tests, and SonarQube shows the drop in issues. Every change is written by Tirion and nothing is merged until SonarQube passes it.

## The crew

| Agent | Job |
|---|---|
| Triage | Admits the patient: runs the install and tests on current Node, reads `npm audit`, outdated deps and SonarQube issues, and records the vitals. |
| Planner | Turns the vitals into an ordered treatment plan: get the build green first, then security, then dependencies, tests and code smells. |
| Surgeon (Tirion) | Takes one job at a time and fixes it on its own branch, with SonarQube checks (Vortex) running while it writes. |
| Verifier | Reruns the build and tests, then waits for SonarQube's quality gate. Only a green gate gets merged. A fail goes back to the Surgeon, at most twice, then it's marked for a human. |
| Night Nurse | Keeps the chart: a timestamped log of every step, and the morning report. |

The agents run on [Omega](https://github.com/future-agi/omega). The code in this repo is written with [Tirion](https://www.tirioncode.com/).

## Night budgets

Four environment variables shape a night:

- `NIGHT_MAX_HOURS`: stop starting new jobs once the night has run this many hours (default 6).
- `NIGHT_MAX_JOBS`: stop starting new jobs once this many jobs have been attempted (default 60).
- `LAZARUS_SURGEON_TIMEOUT_MINUTES`: time limit for one Surgeon try, in minutes (default 90). It must be a positive number; an invalid value stops the night before the first job starts.
- `LAZARUS_ALLOWED_PATHS`: comma-separated path prefixes the codegen policy allows on the patient; unset means "tracked at the job's base commit, or new files in directories that already held tracked files".
- `LAZARUS_PATIENT_INSTALL_COMMAND`: shell-free install command line for the patient checkout (for example `npm install --legacy-peer-deps --no-audit --no-fund`); unset runs `npm ci` with a lockfile, `npm install` without.
- `LAZARUS_PLAN_CONCERNS`: comma list of concerns the planner keeps (build, tests, security, deps, smells, bugs); unset plans every concern the vitals call for.
- `LAZARUS_SONAR_GATE_MODE`: SonarQube quality gate mode: `branch` (default, analyzes the job branch) or `main` (analyzes with projectVersion, reads main branch quality gate, restores on failure).

## Crash safe

Every finished step is saved to disk before the next one starts. Kill the process at any point and restart it: it picks up at the job it was on ("resumed at job 23 of 60"), and nothing that already passed is redone.

## The morning report

A hospital-style chart for the repo: build red to green, coverage before and after, SonarQube issues before and after, CVEs closed, and what still needs a human. Every number links to its proof (the commit, the test run, the SonarQube analysis).

## Status

Being built for the WeMakeDevs Night Shift hackathon (Dec 17 to 23, 2026). See [docs/PLAN.md](docs/PLAN.md).

## Tools used

- Tirion (Sonar): writes the code in this repo and the fixes on the patient.
- Omega (Future AGI): runs the agents.
- SonarQube Cloud: quality gate for this repo and for every fix on the patient.

## License

Apache-2.0
