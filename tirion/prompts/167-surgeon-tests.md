Prompt 165 changed src/agents/surgeon.ts but its tests are missing, so coverage fell from 97.4% to 96.7% lines. Write the tests in test/agents/surgeon.test.ts, plus the small fixes below in src/agents/surgeon.ts and src/agents/planner.ts. Start writing the tests right away, a few at a time, and run them as you go.

Fixes first (tiny):
1. prepareWorktreeInstall passes buildTirionEnv to the patient's install command, so its install scripts could read the model API keys. Pass only PATH and HOME.
2. planner.ts, FAST_SUITE_RULE says "about 5 seconds" for every suite. Use the measured durationSeconds: "The whole suite takes about 7 seconds: ...".

Tests, with fakes only:
3. readTirionSessionId: a good header, a missing file, no header, a broken line before it, an odd id.
4. buildResumePrompt: with failure reasons, without them.
5. A first try that uses up its budget, then attempt 2: it runs the same profile and model, its arguments start with "--resume" and the session id, and its prompt is the resume prompt. Then the same with an ending of "other": the next model, no "--resume".
6. A resumed run that fails fast with a clean worktree logs surgeon.resume_failed and the next model runs without "--resume".
7. The bench: a model that fails fast on two different jobs is logged once as surgeon.model_benched and skipped on the third job; with every model benched the list is tried as before.
8. The install: runs once when package.json exists and node_modules does not; is skipped when node_modules exists or package.json is missing; a failed install logs ok false and Tirion still runs; its env has no NVIDIA_API_KEY.
9. The memory files: a foreign run id, broken JSON, wrong value types, and an old file without "sessions" all mean nothing is remembered.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Coverage must be back at 97.4% lines or more.
