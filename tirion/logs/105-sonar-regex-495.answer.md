All checks pass:
- 923 tests pass
- TypeScript typecheck (`npx tsc --noEmit`) passes
- Coverage maintained at 92.77% lines overall (threshold: 80%)

**Summary of changes:**

1. **`src/agents/triage.ts`** (line 495): Fixed the regex from `/^([<>=!]+)(.+)$/` to `/^([<>=!]+)([^<>=!].*)$/` to resolve SonarQube rule `typescript:S8786` (super-linear backtracking)

2. **`test/agents/triage.test.ts`**: Added test case for one-part ranges with prerelease versions (`<=2.5.5` and `>=3.0.0-beta.1`)

The grep search confirmed no other occurrences of the problematic `([<>=!]+)(.+)` pattern exist in the codebase.