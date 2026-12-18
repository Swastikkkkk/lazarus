All commands pass. Here's the summary:

**Changes made:**
1. **test/night.test.ts** - Added new `describe("after vitals")` block with 4 tests:
   - `plan(1), all fakes pass`: verifies `steps.triage` called twice, second call has `checkpoints` undefined, events include `triage.vitals` with phase "after"
   - `plan(3) with NIGHT_MAX_JOBS=1`: verifies reason is `NIGHT_MAX_JOBS` and `steps.triage` still called twice
   - `steps.verifier fails every time`: verifies `steps.triage` called once when nothing merges
   - `plan(1), triage resolves then rejects`: verifies events include `night.vitals.after_failed` with reason "npm ci failed" and last event is `night.finished`

2. **test/nurse/report.test.ts** - Added import for `toRelativeLink` and 5 tests for it:
   - Absolute path under cwd → `../../runs/x.jsonl`
   - Path outside cwd (temp dir) → `null`
   - Relative path → `../../runs/x.jsonl`
   - HTTPS URL → unchanged
   - `null` → `null`

3. **test/nurse/nurse-agent.test.ts** - Added test for `buildFallbackNote`:
   - Verifies a job with two rejected attempts then `needs_human` is counted once as `needs_human`, not as rejected

**Results:**
- All 576 tests pass
- Build passes (`npm run build`)
- Coverage passes (`npm run test:coverage`) - 93.56% statements, 82.67% branches, 96.51% functions, 93.7% lines