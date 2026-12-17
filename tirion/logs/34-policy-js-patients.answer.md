The changes are complete. All tests pass (465), build passes, and coverage passes (100% for codegen-policy.ts).

**Summary of changes:**

1. **`src/policy/codegen-policy.ts`** - Extended the `no-exclusion` rule to:
   - Check `sonar-project.properties` and `.sonarcloud.properties` for any added `sonar.` property line
   - Check `package.json` for exclusion keys (`exclude`, `exclusions`, `ignore`, `coveragePathIgnorePatterns`, `testPathIgnorePatterns`, `skip`) and config block changes (`nyc`, `jest`, `standard`, `eslintConfig`)
   - Check `.nycrc`, `.nycrc.json`, `.nycrc.yml`, `.eslintignore`, `codecov.yml` for exclude/ignore entries (special handling for `.eslintignore` where any non-comment line is an ignore pattern)
   - Maintained existing checks for `tsconfig.json`, `vitest.config.ts`

2. **Extended the `no-skipped-tests` rule to:**
   - Detect new skipped test patterns: `t.skip(`, `test.skip(`, `{ skip: true }`, `skip: true`, `t.todo(`, `test.only(`, `tape.only(`
   - Reject deletion of test files under `test/` or `tests/` directories

3. **`test/policy/codegen-policy.test.ts`** - Added comprehensive tests for all new rules (87 total tests, all passing)

**Test results:** 465 tests passed, build successful, coverage for `codegen-policy.ts`: 100% statements/functions/lines, 95.91% branches.