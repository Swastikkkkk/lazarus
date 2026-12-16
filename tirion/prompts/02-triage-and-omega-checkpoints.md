Continue building Lazarus in this repository. Read README.md, docs/PLAN.md, package.json, src/ and test/ first. The scaffold (step 1) is done and its tests pass. This step has two parts.

PART A: move checkpointing onto Omega's own primitives.
The brief requires checkpoints to use Omega's own primitives, not a homegrown store. Read node_modules/@future-agi/omega-core/dist/workflow-runs.d.ts, dist/workflow.d.ts and dist/subagents.d.ts, and the matching README sections, to find the file-backed workflow run store (FileWorkflowRunStore) and the subagent session store (FileSubagentSessionStore). Use them for the night's checkpoints: one durable run per night, with a record per job and step carrying job id, step, status and commit sha, stored under runs/state/. Keep the public surface in src/state/checkpoint-store.ts as a thin adapter over the Omega store, so the rest of the code calls the same methods: markStep, isDone, lastUnfinished, load and save. Do not write your own file-locking, write-then-rename or JSON store if Omega provides one. Update test/state/checkpoint-store.test.ts so it tests the adapter against a real temp directory. Remove any code made obsolete by this change.

PART B: the Triage agent.
Create src/agents/triage.ts. Triage admits the patient: it takes the target repo checkout path inside workspace/target (cloned from TARGET_REPO_URL and TARGET_BRANCH by config, never hardcoded) and produces a vitals record with:
- build result (from npm run build, or the first available script if there is none)
- test result: pass and fail counts (from the test command's exit status and output)
- npm audit results from `npm audit --json`: counts by severity and the list of package names with advisories
- outdated deps from `npm outdated --json`: count and names
- SonarQube issues for the patient project from the SonarQube Cloud web API: bugs, vulnerabilities, code smells, security hotspots and coverage, read from env SONAR_TOKEN, SONAR_ORGANIZATION and SONAR_PROJECT_KEY_PATIENT. Do not hardcode them. If any are missing, record that as a missing value, not a failure.
Split it into small functions: runCommand (uses node:child_process execFile, with no shell), parseAudit, parseOutdated, fetchSonarMetrics (uses global fetch), and buildVitals. Every command and fetch goes through an injected runner so the parsing logic can be tested. Each step writes an event to the JSONL logger and a checkpoint through the Part A adapter, so a crash in the middle resumes at the next unfinished step and does not redo finished ones.

Tests: unit tests in test/agents/triage.test.ts for parseAudit, parseOutdated, buildVitals and fetchSonarMetrics, using fixture JSON and an injected fake fetch and fake runner. Mocks are allowed in unit tests only. Do not write any code that depends on the network in the unit tests. Keep coverage of new code at 80% or more.

Rules: do not create or change anything under .github/. Do not add secrets. Do not add AI attribution anywhere. Do not run git commit or git push; the workflow commits. Before you finish, run npm run build, npm test and npm run test:coverage and make them pass. Your final reply should be short: what changed in Part A, the Triage functions and their tests, the coverage numbers, and anything you could not do.
