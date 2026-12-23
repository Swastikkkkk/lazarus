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
| 18 | Planner as an Omega agent | built by GLM (e857842) |
| 19 | Nurse lessons in Omega memory | built by GLM (c3dd690) |
| 20 | Branch coverage to 80% | built by Qwen (fa584c3) |
| 21 | Record SonarQube condition values per job | built by Nemotron (c1d39c2), 439 tests |
| 22 | Planner calls a real model | built by Qwen (c5773c6) |
| 23 | Omega tracing for every step | built by Qwen (1051d94) |
| 24 | Surgeon timeout from the environment | built by Qwen (f1e9056) |
| 25 | Allowed paths per patient | built by Qwen (dbfffa0) |
| 26 | Verifier compares tests against the patient baseline | built by GLM (c9eb8bb), 417 tests |
| 27 | Lessons recorded and read by the Planner | built by Qwen (5575dc9), 431 tests |
| 28 | (number skipped) | not used |
| 29 | Verifier installs dependencies in the job worktree | built by GLM (c338b1c), 425 tests |
| 30 | Planner priority parsing so model plans are not dropped | built by Nemotron (908c0dc), 438 tests |
| 31 | Surgeon prompt points at the worktree, plus plan concerns | built by GLM (147ed28), 435 tests |
| 32 | Triage diagnosis as an Omega agent | built by Nemotron (9902327). Left 2 slow tests and 1 skip, fixed in 36 |
| 33 | Nurse morning report as an Omega agent | built by Nemotron (9a8989c), 504 tests, coverage 93.68% |
| 34 | Policy rules for JavaScript patients | built by Nemotron (4f162f4) |
| 35 | Sonar gate that works on the free plan (main mode, restore on fail) | timed out on all 4 models, too big. Split into 38 and 39 |
| 36 | Fix the Triage agent tests and remove the skip | built by GLM (f895401), 485 tests, no skips |
| 37 | Verifier compares failing tests by name, one flake retry | built by Nemotron (b98000c), 523 tests |
| 38 | Gate reads the new analysis by CE task id, fails fast on 4xx | built by Nemotron (09b7532), 528 tests |
| 39 | Gate main mode: per-job projectVersion, restore master on fail | built by Nemotron (e65f653), no tests, fixed in 42 |
| 40 | Unique tape test names, failures compared per name count | built by Nemotron (ea0d0da), 540 tests |
| 41 | Fix 6 Sonar reliability issues from 37 and 40 | built by Nemotron (bd6a194) |
| 42 | Tests for the gate main mode and restore | built by Nemotron (bc4ee11), 551 tests, gate.ts 91% |
| 43 | Last 2 Sonar issues, including a restore poll bug | built by Nemotron (e4d88e5), 552 tests |
| 44 | Transitive security fixes: audit details, planner titles name the direct dependency | built by Nemotron (e2aa4e3), 558 tests |
| 45 | Main mode scans with the patient's branch name, not the Lazarus ref | built by Nemotron (91021b5), 559 tests |
| 46 | One job per shared fix, skip jobs already done before the Surgeon | built by Nemotron (147fd44), no tests |
| 47 | Tests for 46 | every model failed, no code, split into 47b and 49 |
| 47b | Pre-check tests with a fakeable command runner | built by Nemotron (c3fe3e4), 566 tests |
| 48 | Re-measure vitals after the night, relative report links, count jobs once | built by Nemotron (b634371), review found 3 bugs, no tests |
| 49 | Planner grouping tests | built by Nemotron (b4095d9) |
| 50 | Fix 48: really re-run triage, re-measure at the job limit, absolute links | built by Nemotron (b15471d) |
| 51 | Tests for 48 and 50 | built by Nemotron (0099e54), 576 tests, 93.7% lines |
| 52 | Reuse Tirion sessions only within the same night, run id from LAZARUS_RUN_ID | built by Nemotron (ffa2034), 583 tests |
| 53 | No em dashes or absolute paths in the morning report | built by Nemotron (2e7acc1) |
| 54 | Dependency version lines pass the policy's config block check | built by Nemotron (83f28af), 587 tests |
| 55 | No dashes in the Nurse's model note | built by Nemotron (b34ed6f), 590 tests |
| 56 | Sonar sources and tests scope from LAZARUS_SONAR_SOURCES and LAZARUS_SONAR_TESTS, job and restore scans | built by Nemotron (93b7eb7), 597 tests |
| 57 | Planner ignores npm audit fixes that would downgrade a package | built by Nemotron (35020b9), 619 tests |
| 58 | Omega Planner retries once on LAZARUS_AGENT_FALLBACK_MODEL when its model stalls | built by Nemotron (2778003), 603 tests |
| 59 | Git never waits for input (GIT_TERMINAL_PROMPT=0, 10 min timeout) | built by Nemotron (a63273a), 621 tests |
| 60 | Surgeon coverage tests (input prompts, resume from checkpoints, session reuse) | built by Nemotron (a35ace0), 634 tests, surgeon.ts lines 80% to 90% |
| 61 | Fix gate findings: fixed git PATH, Number.NaN | built by Nemotron (0c79e53), 634 tests |
| 62 | Write the fixed PATH at the git call so Sonar can see it | built by Nemotron (a099e34), 634 tests, gate green again |
| 63 | Triage agent coverage tests (reply shapes, JSON extraction, every validation failure) | built by GLM (78fcbfb), 661 tests, triage-agent.ts lines 83% to 99% |
| 64 | Nurse and gate coverage tests (note validation, quality gate polling, retries) | built by Nemotron (663b0d1), 697 tests, nurse-agent.ts 88% to 97%, gate.ts 92% to 94% |
| 65 | Verifier coverage tests (build start failure, policy check, changed files, lcov edge cases) | built by Nemotron (4012c3a), 715 tests, verifier.ts lines 92% to 100% |
| 66 | Night and surgeon coverage tests | too big: Nemotron timed out, Qwen and MiniMax failed; no code changed, split into 67 |
| 67 | Night coverage tests (patient checkout, budget validation) | built by Nemotron (c6c97ef), 723 tests, night.ts lines 93% to 96% |
| 68 | Handover script module for the morning video | too big: every model hit the 15 minute limit; no code changed, parked |
| 69 | Handover email digest | cancelled before it ran; not built yet |
| 70 | Discord handover message (bot or webhook, video attached up to 10 MB) | built by Tirion (3c670c9), 742 tests |
| 71 | Whole sample video in one prompt | too big: every model hit the 15 minute limit; split into 73 to 77 |
| 72 | Fix Sonar S3923 in the Discord module | built by Nemotron (f39c163), 742 tests |
| 73 | Remotion project skeleton for the handover video, Piper voice script | built by Nemotron (4694e7c), typecheck passes |
| 74 | Avatar portraits for Dr. Triage, Dr. Scalpel and Nurse Night | built by Nemotron (a7549cf), typecheck passes |
| 75 | Register the Remotion root | built by Nemotron (c1a884a) |
| 76 | Play each line's audio at its own time | built by Nemotron (698b89b) |
| 77 | Card text size, Poppins, under 45 seconds | built by Nemotron (0105dd7); sample renders at 44.6 s |
| 78 | Plain-language morning summary for Discord and email | built by Nemotron (0797814); 758 tests, Sonar gate green |
| 79 | Keep finished work when Tirion ends incomplete; shorter Surgeon steps | built by Nemotron (0c040f9); 765 tests |
| 80 | Read the real run_outcome reason from Tirion logs | built by Qwen (7f5bf46); 766 tests |
| 81 | A skipped install or build is not a failure in triage | built by MiniMax (f847a80) |
| 82 | Short Surgeon prompts: set the version npm audit suggests, install once | built by Qwen (3956779); 779 tests |
| 83 | The night stops starting jobs when the time left is too short | built by Nemotron (be1e869); 772 tests |
| 84 | Honest plain morning summary with no repeats | built by Qwen (25e7ba0); 798 tests |
| 85 | Switch the Surgeon's model the moment it goes silent | built by Qwen (32dd82b); 827 tests, lines 96.05% |
| 86 | A job skipped for time is not counted as rejected | built by Nemotron (2772b09); 829 tests, lines 96.13% |
| 87 | A test that also fails on the base commit is flaky, not new | built by Nemotron (f02163e); not wired in and a type error, fixed in 88 and 89 |
| 88 | A quick Tirion failure moves to the next model | built by Nemotron (6844cae); 850 tests, lines 96.12% |
| 89 | Wire the flaky check into the night (merge-base, worktree, skip over 5 failures) | built by Nemotron (f9ee05c) |
| 90 | Catch a try that uses its whole budget; say why Tirion stopped, cleaned | built by Nemotron (9c3197f); 879 tests, lines 96.05% |
| 91 | Reject failures whose names can't be read; night-level flaky test | built by Nemotron (3f84bce); 883 tests, lines 96.04% |
| 92 | Always measure the after vitals, even when the night runs out of time | built by Nemotron (fcea9e0); 885 tests, lines 96.03%, CI green |
| 93 | Policy judges the job's whole branch against its base, not only the last commit | built (7c6e472); fixes the J32 and J33 false alarms |
| 94 | Audit to zero, first try | built (d8b4a86); logic replaced by 97 and 98 |
| 96 | Audit chains, combined | cancelled at 83 min, too big; split into 97 and 98 |
| 97 | Record severity, vulnerable range, direct parents, dev-only parents, patched version in the vitals | built on the third try (caaf0b0, 779d1a9) |
| 98 | Plan audit jobs by dependency chain | built (97f025f, 43840e3); partial work kept after a timeout, tests passed |
| 99 | Dependency jobs never reformat code; first-answer wait 240 s to 420 s | built (bd54cd6) |
| 100 | Second pass for needs-human jobs that failed at the Surgeon or policy stage | built (0784951); 905 tests |
| 101 | SonarQube issues fetched per file; one job per file and type, at most 5 issues | built (a8aa6b1); 914 tests |
| 102 | Coverage back up, singular job titles | built (ac23ba1, a5d39ba); 954 tests, lines 94.9% |
| 103 | Fix 9 new Sonar issues in triage.ts (unawaited logs, backtracking regexes) | built on the second NVIDIA key (07bf0cd) |
| 104 | Low or moderate findings whose only fix is a downgrade, or with no patched version, get no job and are listed in the report | built on the second NVIDIA key (e5bfe78) |
| 105 | The last backtracking regex in triage.ts | built in 3 min on the second NVIDIA key (87f8851); Lazarus gate green |
| 106 | Coverage: triage, flaky tests, discord | built (1097df5); 993 tests |
| 108 | Update two tests that 104 changed on purpose | built (044766a); 955 tests at that point |
| 109 | Tests for the version checks that decide whether a safe fix exists | built (013d8e5); 1033 tests, lines 96.3% |
| 110 | Verifier checks for audit-chain and per-file Sonar done conditions, gate checks the rules are gone, planner sonarIssues | built (0d51f2c); its run ended before tests, finished in 113 |
| 111 | Surgeon profile and model list, retry re-verifies existing branch work, policy false alarm on test-exclude | built on the second NVIDIA key (6e74570) |
| 112 | Surgeon de-duplicates on profile and model, moves to the next entry when throttled | built on the second NVIDIA key (ae20ad0); 1089 tests, lines 97.4% |
| 113 | Tests for 110 and the package name-list fix | built (4e84468); 1078 tests at that point |
| 114 | A passing per-file Sonar check is a note, not a failure | built (3a8174e); 1090 tests |
| 115 | Override the intermediate package for chains whose leaves have no patched version; skip low findings with range "*" | built on the second NVIDIA key (68aea0f); 1093 tests, lines 97.4% |
| 116 | Patched-version check for every advisory package, not only fixAvailable false | built (af301de); 1101 tests |
| 117 | Sonar jobs may not change existing test lines; gate removes .scannerwork, policy ignores it | built on the second NVIDIA key (d79ba7a); 1115 tests |
| 118 | Sonar job guidance: same behaviour, no protocol algorithm changes, code-unit sort order, no suppressions | built (a74b45f); 1117 tests, lines 97.45% |
| 119 | Record every npm audit package (audit.chain, via-only ones too) so the planner can override the intermediate | built (db0a46f); 1120 tests; on the real audit it plans the istanbul-lib-instrument override |
| 120 | "No safe fix" outcome, in one prompt | ran out of time installing node_modules; no code. tirion.yml now runs npm ci first; split into 120a and 120b |
| 120a | "no_safe_fix" job state when the Surgeon refuses an unsafe change, no retry, counted apart | built on the second NVIDIA key (1ccc93c); 1128 tests |
| 120b | "No safe fix" jobs shown in the morning report and plain summary | built (db032e1); 1133 tests, lines 97.67% |
| 121 | Two Surgeon bugs that turned fixable jobs into "needs a human" | built (8b53de5) |
| 122 | Nurse's note says "no safe fix" for jobs that ended that way, not "rejected" | built (20ca870) |
| 123 | Keep working until morning instead of stopping after the first plan, in one prompt | Groq refused the request size; no code. Split into 123a and 123b |
| 123a | Fix rounds, in one prompt | timed out with no code; split into 123a1 and 123a2 |
| 123a1 | Fix rounds module (src/rounds.ts) | built (3fe95da) |
| 123a2 | Fix rounds wired into the night | built (6068888) |
| 123b1 | Watch rounds module | built (c8e3e35) |
| 123b2 | Watch rounds wired into the night | built (1ca869f) |
| 124 | Time limit on every patient command, after night 6 stalled for two hours | built (b5f17de) |
| 125 | Morning report covers every leg of a night, not only the last | built (4aa174c) |
| 126 | A job renumbered in a fix round gets its own branch | built (9b37c88) |
| 127 | Shorter chat summary | no code (both models timed out); replaced by 132 |
| 128a | Chat bot commands: status, report, goodnight, wakeup | built (5d566c7) |
| 128b | Discord and Slack endpoints for the commands, as Vercel functions | built (16e2745); live in both apps |
| 129a | Jira client | built (b51d8b0); 19 tests |
| 129b | Jira sync: night events become ticket moves | built (918ba96); 25 Jira tests |
| 129c | Jira sync wired into the night | built (3a879df); 1328 tests; a test night made 5 real tickets |
| 130 | Short bot replies with emojis | built (d188317); live in Slack and Discord |
| 131a | ICU monitor model for the morning report | built (f5adbda) |
| 131b1 | ICU monitor drawing | built (ef78494) |
| 131b2 | ICU monitor section in the report page | built (37a8e4a); 1344 tests |
| 131c | Monitor shapes never overlap or draw backwards | built (537791d) |
| 131d | Monitor tiles one fact per line | built (f6f66b5) |
| 132 | Short chat card for Slack and Discord | built (3de2c58); night 6 card is 770 characters |
| 133 | Agents as real Jira assignees | built (5af85cb); 1355 tests |
| 135a | Readable ticket names, like "Upgrade tape safely" | built (3b78804) |
| 135b | Ticket moves as one-line Slack and Discord posts (module) | built (688a6c3) |
| 135c | GitHub issue per ticket (module) | built (522ee14) |
| 136 | Future AGI evaluation of each night (module) | built (3eb7f90); 1410 tests |
| 135d | Chat lines and GitHub issues wired into the Jira sync and the night | built (0d64889); 1417 tests; a dry replay of night 6 gave 7 tickets, 7 linked issues and 29 chat lines |
| 137 | Future AGI checks in every morning report: a section, a .eval.json and a line in the chat card | built (fad62f4); 1430 tests |
| 134 | At most 4 tickets a night, short comments | built after one cancelled run (c90d4f8); 1438 tests |
| 139 | The Future AGI line always says something, offline or cloud | built (15aef1d); 1443 tests |
| 138 | Readable ticket names for logs with no plan, guessed from the job title | built (bca628d); 1452 tests |
| 140 | Retry a GitHub issue link that failed, after KAN-18 missed its issue in the 6-hour night | built (d725444); 1455 tests; applies from the next leg or night |
| 141 | GitHub issue text: "Night:" on its own paragraph; "advisories" counts as security for names | built (87d2bd3); 1457 tests |
| 142 | Clear the 9 findings that turned the SonarQube gate red | built (4124003); 1475 tests; gate on main green again |
| 143 | A public certificate or a replaced fixture key passes the policy, real secrets still fail | built (2c4c9a3); 1489 tests |
| 144 | One job per failing test file, with a done condition that can be met | built (c9d1174); 1507 tests |
| 145 | Renamed assertions, partly fixed jobs, a second pass for verification and gate | built (a4b82e9); committed with 2 failing tests; repaired by 154, and the workflow now tests before it commits |
| 146 | Retries change the model, throttled work is kept, the Planner asks again after bad JSON | built (8f34313); 1532 tests |
| 147 | No repeated Jira moves; GitHub labels are made once; issue writes in one queue | built (6d33425); 1515 tests |
| 149 | Slack and Discord posts in order, with retries and a warning when one is lost | built (8450f03); 1560 tests, with the 2 failures from 145 |
| 150 | Every key header on a line is judged; the key itself never reaches a log | built (5e93b47); policy tests 132 |
| 151 | Label color GitHub accepts; long test errors read in full | built (7755155); 1568 tests, with the 2 failures from 145 |
| 152 | Partly fixed jobs in the report | built (5ca667c); 1640 tests; first run lost to a merge conflict, tests added by 164 |
| 153 | Model rotation goes around the list | built (610a05e); 1570 tests, with the 2 failures from 145 |
| 154 | The last retry is a real third attempt | built (bb46dde); 1585 tests, all pass; the rest moved to 157 |
| 155 | Jobs that write tests for untested lines, instead of idling | built (273d6ee); 1639 tests |
| 156 | One log per night, across restarts | built (2f5facc); 1617 tests |
| 157 | A crashed test run never counts as a fix | built (7690d84); 1606 tests |
| 159 | The Verifier checks test-writing jobs; the baseline moves with each merge | built (3b241af); 1662 tests |
| 160 | Restarts and time down in the report | built (f5a6734); 1680 tests |
| 161 | "/lazarus goodnight 6" gives at least 6 hours | built (86b73c6); 1640 tests |
| 162 | Findings with no safe fix are remembered between nights | built (1fc3f94); 1697 tests; merged from its saved patch after a conflict in two report files (both sides kept, one duplicate import line dropped by hand) |
| 163 | Each test job has its own ticket name | built (802b468); built |
| 164 | Partly fixed notes on Jira and GitHub; tests for 152 | built (75ae8d0); 1710 tests |
| 165 | A timed-out Surgeon continues its session; a model that keeps failing is benched | built (0d6a3f3); 1680 tests; its own tests came with 167 and 172 |
| 166 | The Surgeon may run a fast suite, and looks for state shared between test files | built (b19e0e8); 1666 tests |
| 168 | A failed gate names the rule, file and line | built (daffe35); 1728 tests |
| 169 | Known findings leave the Planner's counts too | built (774a398); 1739 tests |
| 158 | More tests for the night loop; a failed first watch check no longer ends the night | built (faf9d94); 1746 tests |
| 167 | Tests for the Surgeon's session memory, part A | built (c3e38df); 1764 tests; two earlier runs were lost to throttled models |
| 170 | A failed first watch check is tried again | built (a6797d1); 1749 tests |
| 171 | Two slow patterns in triage, found before the gate did | built (4929c7b); 1754 tests |
| 173 | The Discord length limit is tested | built (7d8edfd); 1765 tests, 97.46% lines |
| 172 | Surgeon retry tests; the patient's install no longer sees model keys; the suite hint uses the measured seconds | built (7f75607); 1772 tests, 97.83% lines |
| 174 | Benched models come back after 30 minutes | not built: two runs were stopped before they finished |
| 175 | Short ticket lines, first try | dropped: a small backup model answered, got Slack's link format backwards and left the ticket lines alone |
| 177 | Links for Slack, Discord and plain text, written again | built (df87748) |
| 178 | One short line per ticket move, with an emoji and links | built (f56d940); 1803 tests |
| 179 | Ticket lines link to the GitHub issue and Jira; already fixed is not called merged | built (23c38e9); 1811 tests |
| 176 | The morning card with buttons | built (1e8e624); 1836 tests |
| 180 | Plain words on the card, every line links to its fix, cured jobs drop out | built (70d9cce); 1864 tests |
| 181 | A bracket in a title broke its link, found by trying the card on a real night | built (7496034) |
| 182 | Four slow patterns SonarQube flagged | built (2e3249c) |

## Standing rules

Every run also gets `tirion/RULES.md` first. The rules cover scope, no suppressions or exclusions, no skipped tests, no secrets, no AI attribution, and the build, test and coverage commands. The workflow prepends them.
