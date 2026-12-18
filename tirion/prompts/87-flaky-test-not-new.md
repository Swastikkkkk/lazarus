A fix was rejected tonight because of a test that fails at random, not because of the change. From the real night log:

  J02 (Upgrade nyc): verifier.tests.retry twice, then job.rejected "npm run test-cov has 1 new failing test(s) not in baseline: redirected request is timed ..."
  The Surgeon then redid the same change (690 s) and the second time it passed and merged.

The test is a timing test in request; it fails now and then on the untouched code too. One flaky test cost a whole Surgeon retry.

Fix it in src/agents/verifier.ts only (plus a small helper file under src/agents/ if needed) and its tests.

1. When new failures remain after the existing retry, check them against the untouched code: run the patient's test command on the job's base commit (the commit the job branched from) in a separate temporary git worktree, up to 2 times, and stop early once every remaining name has failed there at least once. A test that fails on the base commit in either run is flaky, not new. Remove the temporary worktree afterwards, also on errors.
2. Remember flaky test names for the rest of the night in the runs state dir (scoped by the night's run id, like the Surgeon's stalled-models file), so later jobs treat them as flaky without rerunning the base.
3. Log verifier.flaky_tests { names, checkedOnBase: true|false } whenever names are dropped as flaky. A fix still fails when at least one new failure also passes on the base every time.
4. Never drop a name that the base passed in every run. Do not skip, exclude or edit any test.
5. Keep the extra base runs within the job: if the base run errors or cannot start, keep today's verdict (the names stay new failures).
6. Tests with mocks for each point, including the J02 example (flaky name dropped, fix passes), a real new failure that passes on base (fix still rejected), the remembered-name path, and worktree cleanup on error.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
