# Lazarus upgrade: codegen checks, Omega agents, Tirion and SonarQube

Status of the three technologies before this upgrade:

- Tirion writes all project code, one headless run per job. Done.
- SonarQube gates every job branch before merge (new-code gate, coverage, duplication, hotspots). Done.
- Omega stores the night's checkpoints and records Tirion sessions. The Planner, Triage and Nurse make no agent decisions, and omega-memory is installed but unused.
- No check inspects what Tirion wrote beyond build, tests and the Sonar gate.

## 1. Codegen policy checks (src/policy/codegen-policy.ts)

Run after the Surgeon commits and before the Verifier. A failing rule rejects the job branch and sends it back to the Surgeon with the rule text, one retry, then needs-human.

Rules:

1. No file outside the job's allowed paths (src/, test/, package.json, tsconfig.json, vitest.config.ts) changes. `.github/`, `tirion/`, `docs/` and `.gitignore` are never touched by a job.
2. No new suppression: `NOSONAR`, `eslint-disable`, `@ts-ignore`, `@ts-expect-error`, `istanbul ignore`, `v8 ignore`, or `// @coverage`.
3. No new exclusion in `tsconfig.json`, `vitest.config.ts` or `sonar-project.properties`.
4. No removed or skipped test: `it.skip`, `describe.skip`, `test.skip`, `.only`, `xit`, `xdescribe`. A test count that drops fails the job.
5. No secret-shaped string (`nvapi-`, `ghp_`, `AKIA`, `-----BEGIN`) in the diff.
6. No AI attribution in the commit message (`Co-Authored-By`, `Generated with`, `Claude`).
7. Diff budget: at most 400 changed lines per job. Larger diffs are split by the Planner.

Each rule returns a named result so the morning report can show it as proof.

## 2. Omega agents

- Planner agent: an Omega agent (omega-sdk `agent` and `runAgent`, tools defined with `tool`) reads the Triage vitals, the open Sonar issues and the lessons from past nights, and returns an ordered job list as JSON. The deterministic planner stays as the fallback when NVIDIA_API_KEY is absent, and the run log records which one ran.
- Lessons: each night the Nurse writes what failed and why into omega-memory (ActionEpisodeLedger). The next night's Planner reads them, so the crew stops repeating the same mistake.
- Every Omega agent call is traced (omega-sdk `traced`) and the trace ids go into the morning chart.

## 3. SonarQube

- Triage pulls open issues per rule and per file into the Planner input, so a Sonar issue becomes a job.
- Gate records the quality-gate condition values for each job in the checkpoint, not just pass or fail.
- The morning chart links each merged job to its Sonar project status.

## 4. Tirion

- Each job prompt embeds the codegen policy rules, so Tirion avoids the rejected patterns on the first try.
- A retry prompt includes the failed rule text and the policy result.

## Order of work

1. Codegen policy checks, with unit tests (Tirion prompt 14).
2. Planner as an Omega agent with the deterministic fallback, and tests with a fake agent (Tirion prompt 15).
3. Lessons in omega-memory, read by the Planner (Tirion prompt 16).
4. Per-job Sonar condition values and morning chart links (Tirion prompt 17).
5. Dry run on the request fork, then the 6-hour run.
