# Tirion prompts

All code in this repo is written by Tirion, run from the repo root. Each prompt we send is recorded here after it runs, with what Tirion built, so the build history is easy to follow.

| # | Prompt | Result |
|---|---|---|
| 0 | Smoke test: Tirion reads the repo and answers | passed (run 49904019088) |
| 1 | Scaffold: TypeScript project, checkpoint store, JSONL logger, tests | built: 22 tests, 100% line coverage on src/ (run 49913592843) |
| 2 | Omega checkpoints and the Triage agent | built (run 49917822917) |
| 3 | Planner: ordered repair jobs | built (run 49921280297) |
| 4 | Surgeon: runs Tirion per job on its own branch | built (run 49926941004) |
| 5 | Verifier: build, test, coverage per job | built (run 49958104200). An earlier combined verifier and gate run (49939877056) was cancelled at the 120-minute job limit; its output was lost |
| 6 | Gate and merge: SonarQube gate on each job branch | built (run 49960678995) |
| 7 | Night runner: the loop that runs the crew | built (run 49964371162) |
| 8 | Night Nurse: morning report and HTML chart | built (run 50001760099) |
| 9 | Fix the nine open SonarQube issues on new code | fixed (run 49996133676) |
| 10 | Fix the path issue flagged by SonarQube | fixed (run 50002197295) |
| 11 | Fix Nurse and environment issues | fixed (run 50010589256) |
| 12 | Inline the fixed PATH literal for the last Sonar issue | fixed, CI green (run 50013026712) |
| 13 | Branch coverage (first attempt) | cancelled at 120 minutes. It still pushed 3 test files with 5 failing tests, fixed in 15 and 17 |
| 14 | Codegen policy checker, wired into the verifier | built (run 50024720072). It broke about 7 verifier tests, fixed in 15 and 17 |
| 15 | Fix the five failing verifier tests | fixed (run 50042876721) |
| 16 | Fix the remaining verifier tests (first attempt) | lost: work done, commit failed on a rebase conflict |
| 17 | Fix the remaining verifier tests (retry) | fixed, all 322 tests pass locally (run 50074568952) |
| 18 | Planner as an Omega agent | cancelled: superseded by a later push before it ran. Needs re-queuing |
| 19 | Nurse lessons in Omega memory | cancelled: superseded by a later push before it ran. Needs re-queuing |
| 20 | Branch coverage to 80% | queued, not yet run: dropped when a push carried two prompt files; only the last file runs |
| 21 | Record SonarQube condition values per job | queued, pending |

## Standing rules

Every run also gets `tirion/RULES.md` first. The rules cover scope, no suppressions or exclusions, no skipped tests, no secrets, no AI attribution, and the build, test and coverage commands. The workflow prepends them.
