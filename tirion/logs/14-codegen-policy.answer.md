All tests pass and the coverage for `codegen-policy.ts` is 100%. Here's a summary:

**Files added:**
- `src/policy/codegen-policy.ts` - The codegen policy check with 7 rules
- `test/policy/codegen-policy.test.ts` - Tests with one passing and one failing case per rule (53 tests)

**Files modified:**
- `src/agents/verifier.ts` - Runs policy check before build, records results in checkpoint under step name "policy", includes policy results in verification result
- `src/night.ts` - Passes `gitRunner` to verifier for policy check
- `test/agents/verifier.test.ts` - Updated tests to provide `gitRunner` mock

**Test results:** 261 tests pass (261/261)

**Coverage for codegen-policy.ts:** 100% (statements, branches, functions, lines)