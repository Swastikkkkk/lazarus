Prompt 48 has three bugs and no tests for its new code. Touch only src/night.ts, src/nurse/markdown.ts, src/nurse/html.ts and their tests (test/night.test.ts, test/nurse/report.test.ts, test/nurse/html.test.ts, test/nurse/nurse-agent.test.ts). Under 200 lines.

1. src/night.ts, the "after" re-measure block (around line 238). It calls context.steps.triage with context.checkpoints, but buildVitals skips every step already marked done under the "triage" job, so it returns the baseline vitals and the report would show after = before. Call it with `checkpoints: undefined` so every step really runs again. Remove the loop that marks "triage-after" checkpoint steps.
2. Same block: it only runs when reason === "plan_complete", so a night that stops at NIGHT_MAX_JOBS (the usual case) never re-measures. Run it when counts.jobsMerged > 0 and reason is not "NIGHT_MAX_HOURS".
3. toRelativeLink in src/nurse/markdown.ts and src/nurse/html.ts prefixes "../../" even to absolute paths, giving "../..//home/...". For an absolute path, first make it relative to process.cwd() with path.relative, and use forward slashes. If that relative path starts with "..", it is outside the repo: return null (no link). Then prefix "../../". Web links stay as they are. Put toRelativeLink in one place (export it from markdown.ts and import it in html.ts) instead of two copies.

Tests with fakes only:
- night: a fake triage step that records the options it gets; with one merged job and reason NIGHT_MAX_JOBS it is called twice and the second call has checkpoints undefined; events include a triage.vitals with detail.phase "after".
- night: with no merged job, triage is called once.
- night: the second triage call throws, events include night.vitals.after_failed and the night still finishes.
- links: an absolute path inside process.cwd() becomes "../../runs/x.jsonl"; an absolute path outside it gives no link; an https link is unchanged.
- nurse-agent: a job rejected twice and then needs_human counts once, as needs_human, in the fallback note.

Run the touched test files first, then the whole suite. Everything must pass, coverage must not drop below 93.5% lines, no skipped tests.
