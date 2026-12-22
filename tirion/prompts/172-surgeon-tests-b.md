Two tiny fixes and the tests for the Surgeon's memory between tries. Add the tests in a new file, test/agents/surgeon-retry.test.ts; look at how test/agents/surgeon.test.ts builds runSurgeon with a fake command runner, a fake git runner and a temporary runs directory, and do the same. Start right away and run the new file after each test.

Fixes in src/agents/surgeon.ts:
1. prepareWorktreeInstall gives the patient's install command the env of buildTirionEnv, so its install scripts could read the model API keys. Pass only PATH and HOME.
Fix in src/agents/planner.ts:
2. FAST_SUITE_RULE says "about 5 seconds" for every suite. Say the measured durationSeconds instead, like "The whole suite takes about 7 seconds: ...". Update the tests that hold the old text.

Tests with runSurgeon, two models "nvidia|model-a nvidia2|model-b" and a fake clock:
3. Attempt 1 uses up its whole time budget on model-a (the fake writes a jsonl with a stream_header and session id sess_abc123, and exits 1). Attempt 2 then calls Tirion on model-a with arguments that start with "--resume", "sess_abc123", and with the resume prompt.
4. The same, but the resumed run exits 1 within two seconds with a clean worktree: surgeon.resume_failed is logged and the next call uses model-b without "--resume".
5. model-a exits 1 within two seconds on job J01 and again on job J02: surgeon.model_benched is logged once, and job J03 goes straight to model-b.
6. The install: with a package.json and no node_modules it runs once before Tirion, logs surgeon.prepared, and its env has no NVIDIA_API_KEY; with node_modules it does not run; when it fails, surgeon.prepared has ok false and Tirion still runs.
7. The files surgeon-last-model.json and surgeon-benched-models.json with broken JSON, with another run id, or with wrong value types are treated as empty.

Then run npx tsc --noEmit and the whole suite with coverage. Everything must pass, no skipped tests.
