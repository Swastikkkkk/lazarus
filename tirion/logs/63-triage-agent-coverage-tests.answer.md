Done. All requested work is complete and verified.

**What changed** — `test/agents/triage-agent.test.ts` only (no `src/` changes):
- Reply content shapes: text-part arrays (non-text parts ignored) and undefined content → bare invalid-JSON fallback.
- JSON extraction: prose-wrapped object, unclosed fence, fence without a trailing newline, plain prose, and two unparseable-extraction cases.
- `validateDiagnosis` failures via `it.each` (13 cases: array/null/number, missing/blank/overlong summary, non-array/over-long/non-string risks, non-array/non-string/unknown focus); the focus loop is the last check in the function, so nothing comes after it.
- Runner failures: mocked `planner-agent`'s `omegaRunner` (the factory isn't injectable via options) to cover the missing-key and generic factory-failure fallbacks, plus `PLANNER_MODE=deterministic` skipping the model.
- `deterministicDiagnosis` edge cases: null test counts, null Sonar metrics, high-only audit findings.

**Checks** — `npm run build` ✅, `npm run test:coverage` ✅: 23 files, **661 tests passed, 0 failed/skipped**, and `triage-agent.ts` coverage is now **98.61% lines / 93.07% branches** (up from ~83% / ~67%); only lines 122–123 (the closed-fence slice branch of `extractJsonObject`) remain uncovered.

No commit made, per the standing rule that the workflow commits; the uncommitted paths are the test file and generated `coverage/` output.