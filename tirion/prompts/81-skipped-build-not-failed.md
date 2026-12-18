The fallback triage diagnosis says "build failed: unknown" for a patient that has no build script. The Triage build step records a skipped build as { command: null, exitCode: null, ok: true }, but deterministicDiagnosis in src/agents/triage-agent.ts checks `exitCode !== 0`, so null counts as a failure. The same check is used for install. That wrong "build failed" then reaches the morning report.

1. In src/agents/triage-agent.ts, count install and build as failed only when `ok === false`. A skipped build (ok true, exitCode null) is not a failure and adds no "build" focus. Fix both the risks list and the summary parts.
2. Search src/ for any other place that treats a null build or install exitCode as a failure (vitals rows, the nurse, the summary) and fix it the same way. Touch only what you must.
3. Tests with mocks: skipped build gives no "build failed" in risks or summary; ok false with exit 2 still gives "build failed: exit 2"; install the same.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
