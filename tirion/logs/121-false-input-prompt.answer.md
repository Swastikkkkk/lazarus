Done. Both Surgeon bugs are fixed in `src/agents/surgeon.ts`, with tests in `test/agents/surgeon.test.ts` only.

**What changed**

1. **False "Tirion requested interactive input"** — the prompt scan no longer sees the model's own streamed text:
   - New `isModelTextEventLine` / `splitStdoutForPromptScan` / `promptScanText`: complete stdout jsonl lines with `"type"` of `reasoning_delta` or `text_delta` are dropped from the text `looksLikeInputPrompt` sees; plain stdout lines, stderr, and other jsonl events (tool output, permission requests) are scanned as before.
   - `runTirionCommand` now buffers the unfinished stdout tail across chunks and only classifies complete lines. One refinement the tests forced: a tail that cannot open a `{`-style jsonl line is scanned immediately, so a real prompt without a trailing newline is still caught (that initially broke the existing "kills a real process that asks for input" test).
   - The finished-outcome re-checks (`ExecFileSandbox.run` and `executeTirion`) now go through `promptScanText(stdout, stderr)`, so the model's reasoning cannot re-trigger the flag.

2. **Missed "no safe fix" line** — `readNoSafeFixLine` now accepts markdown-wrapped lines: leading list markers (`- `, `* `, `1. `), a leading `> `, and surrounding `**`/`__`/`*`/`` ` `` pairs, stripped in any order; it returns the clean trimmed line. Mid-sentence mentions still return null.

**Verification** (all after the final edit):
- `npx vitest run test/agents/surgeon.test.ts`: 165 passed, 0 skipped.
- `npx vitest run`: 1144 passed, 0 failed, 0 skipped (27 files).
- `npm run test:coverage`: exit 0 — thresholds met (I did not capture the per-file coverage number for `surgeon.ts` before the time limit; the gate itself passed).
- `npx tsc --noEmit`: clean.

No commit made — the standing rules say the workflow commits, not me. The three uncommitted paths in `git status` are the two edited files plus whatever was already dirty before this run.