Done. Step 3 (Planner) is complete: `npm run build`, `npm test` and `npm run test:coverage` all pass.

**Planner rules** (`src/agents/planner.ts`):
- Fixed rule order, safest first: **build → tests → security (npm audit, one job per package) → deps (outdated, one job per package) → smells (all Sonar findings) → bugs (open issues, when given)**. Inside build, the install repair comes before build-code changes; dependency-version jobs come before code-change jobs.
- One concern per job, never two packages in one job. Sonar findings (smells, hotspots, vulnerabilities, reliability bugs) ride under `smells`; `bugs` is reserved for tracker issues.
- Deterministic: pure function of the vitals, no model call, no clock. `planJobsWithModel` is the reserved hook, not called by default.
- Capped at 60 jobs; the plan records `totalFindings` and `droppedCount` for what didn't fit.
- Each job: stable `J01…` id, `lazarus/job-<id>` branch, and a `tirionPrompt` naming the patient checkout path and the done condition.
- `buildPlan` writes one `plan.ready` JSONL event (job count, dropped count, first five titles) and a `planner:plan` checkpoint, so a resumed night returns the recorded plan instead of planning twice.

**Tests:** 20 in `test/agents/planner.test.ts` (73 total across 5 files) — ordering, one-concern-per-job, doneCondition/prompt content, the 60-job cap, determinism, resume-skip, and failure recovery. Plain fixtures only, no network, no mocks.

**Coverage of `src/agents/planner.ts`:** 100% lines/statements/functions, 98.14% branches.

Couldn't do / notes: the one uncovered branch is the string comparator's equal case, reachable only with duplicate package names, which triage's audit parsing can never produce; and vitest's GitHub Actions reporter can't write its step summary on this read-only CI filesystem (a harmless EROFS warning — the runs exit 0).