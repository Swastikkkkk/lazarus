All tests pass (558), build passes, and coverage is maintained. Let me provide a summary:

**Summary of changes:**

1. **`src/agents/triage.ts`** - Enhanced `parseAudit` to return per-package details for npm >= 7 vulnerabilities format:
   - Added `AuditDetail` interface with `isDirect`, `via` (up to 3 package names), and `fixAvailable` (false, true, or `{ name, version, isSemVerMajor }`)
   - Added optional `details` field to `AuditResult` 
   - Updated `auditFromVulnerabilities` to extract details from the vulnerability entry
   - Updated `auditFromAdvisories` to return empty details for legacy format

2. **`src/agents/planner.ts`** - Updated security job seeds to use details when available:
   - Direct dependencies: use original title "Upgrade X to clear its npm audit advisories"
   - Transitive with fixAvailable object: "Upgrade parent to version in package.json, which clears X"
   - Transitive without usable fix: "Add an npm overrides entry in package.json that pins X to the lowest version that clears the advisories, then install"
   - Added guidance sentence to `CONCERN_GUIDANCE.security`: "If the package is not listed in package.json, upgrade its parent or add an npm overrides entry; never edit node_modules."

3. **Tests updated**:
   - Added test fixture `AUDIT_V2_WITH_DETAILS` in triage.test.ts
   - Added tests for parseAudit details (direct, transitive with fixAvailable object, transitive with fixAvailable false, transitive with fixAvailable true, legacy format)
   - Added planner tests for all four security seed cases
   - Added helper `vitalsWithAuditDetails` for planner tests

**Test results**: 558 passed, 0 failed
**Build**: Passes
**Coverage**: 93.51% overall (triage.ts: 96.49%, planner.ts: 100%)