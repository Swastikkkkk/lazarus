All 559 tests pass. Let me provide a summary of the changes:

## Summary

I implemented the three requirements from the instructions:

### 1. Planner: Group security seeds with same fixAvailable
**File: `src/agents/planner.ts`** (38 lines changed)
- When two or more transitive security packages share the same `fixAvailable { name, version }`, they are now grouped into a single job
- Job title format: `"Upgrade <name> to <version> in package.json, which clears <pkg1>, <pkg2>"` (up to 5 package names, then "and N more")
- Done condition uses the first package: `"npm audit reports no advisories for <pkg1>"`
- Additional packages listed in `promptNote` for the Surgeon's context
- Direct dependencies and packages without shareable fixes remain as individual jobs

### 2. Night: Pre-check for audit/outdated jobs
**File: `src/night.ts`** (82 lines changed)
- Added `preCheckJob()` function that runs before the Surgeon for jobs with done conditions starting with:
  - `"npm audit reports no advisories for"` 
  - `"npm outdated no longer lists"`
- Pre-check runs the patient install command in the patient checkout (which has all previously merged jobs), then calls `checkDoneCondition` from verifier.ts
- If pre-check passes: marks job as `"already_done"`, logs `job.already_done { condition }`, skips Surgeon entirely (doesn't count as merge or failure)
- If pre-check fails/errors: runs the job normally
- Added `"already_done"` to `StoredJobStatus` type
- Added `jobsAlreadyDone` to `NightSummary` interface
- Updated `countJobs()` to count already_done jobs

### 3. Morning report
The `NightSummary` now includes `jobsAlreadyDone` count, so the morning report (Nurse) will automatically have access to this count if it reads the night summary. No changes to the Nurse were needed per the instructions.

**Test results:**
- All 559 tests pass
- Coverage maintained
- Changes: 120 lines (under 160 limit)