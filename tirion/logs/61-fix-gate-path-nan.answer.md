All checks pass. Here's a summary of the changes:

**Fixed two SonarQube issues:**

1. **`typescript:S4036`** in `src/agents/surgeon.ts:227` — Changed `gitCommandEnv` PATH from `"/usr/local/bin:/usr/bin:/bin"` to `"/usr/bin:/bin"` (dropping the potentially writable `/usr/local/bin`).

2. **`typescript:S7773`** in `src/agents/triage.ts:214` — Changed `firstNumber` to return `Number.NaN` instead of `NaN`.

**Updated tests** in `test/agents/surgeon.test.ts` (3 assertions) to expect the new PATH value `"/usr/bin:/bin"`.

**Verification:**
- All 634 tests pass
- `npx tsc --noEmit` passes
- `npm run test:coverage` passes (surgeon.ts: 89.81% lines, triage.ts: 96.57% lines)
- Under 30 lines changed total