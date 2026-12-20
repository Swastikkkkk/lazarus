Done — everything is verified and the working tree is intentionally left uncommitted (repo rules: the workflow commits, Tirion runs never `git commit`).

**What changed**

- `src/policy/codegen-policy.ts`
  - New rule `test-expectation-changed`: for jobs whose `jobConcern` is `smells` or `bugs` (new optional `jobConcern?: Concern` field on `CodegenPolicyInput`, so existing callers keep today's behaviour), a diff against the base that removes or changes an existing line in a test file is rejected; the rule's detail is the file path, so the verifier reports exactly `policy:test-expectation-changed: <file>`. Adding new test lines stays allowed. Test files = paths under `LAZARUS_SONAR_TESTS` (when set), `test/`/`tests/` directories, nested `/test/`/`/tests/` segments, or `*.test.js`/`*.spec.js` names; deletions count via the `+++ /dev/null` header.
  - `allowed-paths` now ignores `.scannerwork/` files instead of rejecting them (night-50546059890 J09).
- `src/agents/gate.ts`
  - After every sonar-scanner run in `runGate` — pass or fail — the `.scannerwork` folder is removed from the job worktree via a new `removeScannerWork` helper (`fs.rm` recursive+force, errors swallowed, missing folder is fine). `report-task.txt` is still read before removal, so CE-task polling is unchanged.

**Tests** (all five required cases plus edge cases: bugs concern, security/other concerns unchanged, no-concern default, non-test file removals, `.spec.js`, `LAZARUS_SONAR_TESTS` path, nested path, deletion, gate pass/fail scan, `.scannerwork/.sonar_lock` ignored with and without `LAZARUS_ALLOWED_PATHS`): `test/policy/codegen-policy.test.ts` (updated the all-rules test to the new 8-rule list) and `test/agents/gate.test.ts`.

**Verification**: `npx tsc --noEmit` clean; `npm run build` clean; `npm test` and `npm run test:coverage` pass — 1107 tests, 27 files, 0 skipped, coverage thresholds met (overall 97.1% lines). Coverage of touched files: `src/policy/codegen-policy.ts` ≈ 98.8% lines / 94% branches; `src/agents/gate.ts` 94.6% lines / 83.1% branches (its uncovered lines are pre-existing restore/poll paths, not the new code).

Nothing remains and nothing fails. One assumption to note: since `verifier.ts` was out of scope, the new rule is driven by the optional `jobConcern` input field; wiring the job's concern into the verifier's policy input is a follow-up for a later prompt.