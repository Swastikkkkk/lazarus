All checks pass. Let me provide a summary of the changes:

## Summary

I've implemented the three required changes to fix the issues from the test night:

### 1. Surgeon provider fallback (`src/agents/surgeon.ts`)
- Modified `readSurgeonModels()` to parse `profile|model` format in `LAZARUS_SURGEON_MODELS` (e.g., `"nvidia|nvidia/nemotron-3-ultra groq|openai/gpt-oss-120b"`)
- Entries without `|` use `TIRION_PROVIDER_PROFILE` as before
- Added `SurgeonModelEntry` interface with `model` and `profile` fields
- Updated `buildTirionArgs()` to accept a profile parameter
- Added `NVIDIA_API_KEY_2` and `GROQ_API_KEY` to the allowed env vars in `buildTirionEnv()`
- Updated `executeTirionStep()` to use the profile from each model entry
- Updated stall/fast-failure logging to include the profile

### 2. No-change after rejected first try (`src/night.ts`)
- In `runAttempt()`, when attempt ≥ 2 and Surgeon returns `no_change`, check if the job branch has commits beyond the base branch
- If commits exist, log `job.reverify_existing { jobId, attempt, commits }` and send the existing work to verification instead of rejecting
- Uses `git rev-list --count baseBranch..jobBranch` to detect commits ahead

### 3. Policy false positive for "test-exclude" in overrides (`src/policy/codegen-policy.ts`)
- Changed package.json exclusion key detection to only match top-level keys (lines matching `^\s*"key":`)
- This prevents false positives for dependency names like `"test-exclude"` inside `overrides`
- Only exact exclusion keys at the top level are rejected: `exclude`, `exclusions`, `ignore`, `coveragePathIgnorePatterns`, `testPathIgnorePatterns`, `skip`

### Tests
- Updated `test/agents/surgeon.test.ts` to match the new API:
  - `readSurgeonModels()` now returns `SurgeonModelEntry[]` objects
  - `buildTirionArgs()` now takes a profile parameter
  - Added test for `profile|model` format parsing

All 1055 tests pass, TypeScript compiles cleanly, and coverage remains at 96.99% (well above the 80% threshold).