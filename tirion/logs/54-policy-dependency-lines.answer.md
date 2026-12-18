The fix is complete. Let me provide a summary:

**Summary of Changes:**

1. **`src/policy/codegen-policy.ts`** (lines 234-242): Added logic to allow dependency version entries for the config blocks (`nyc`, `jest`, `standard`, `eslintConfig`). The fix uses a regex that matches version strings like `"^15.1.0"`, `"~17.0.0"`, `"29.x"` while still rejecting config objects, booleans, arrays, and other non-version values.

2. **`test/policy/codegen-policy.test.ts`**: Added 4 new tests:
   - `"passes for nyc dependency version in package.json"` - allows `"nyc": "^15.1.0",`
   - `"passes for standard dependency version in package.json"` - allows `"standard": "~17.0.0"`
   - `"fails for nyc boolean value in package.json"` - rejects `"nyc": true`
   - `"fails for jest array value in package.json"` - rejects `"jest": ["x"]`

**Test Results:**
- All 587 tests pass (including 91 policy tests)
- Build passes
- Coverage for `src/policy/codegen-policy.ts`: 100% statements, 96% branches, 100% functions, 100% lines