Done. Everything passes.

**Changed:** added `test/agents/surgeon-memory.test.ts` (10 tests, no src changes):
- `readTirionSessionId`: returns `sess_6e22963034f4c3cc` from a `stream_header` line; null for missing file, no `stream_header`, id `SESS-1`, and header without `data`; broken JSON, a JSON number and empty lines before the header are skipped.
- `buildResumePrompt`: starts with `RESUME_PROMPT_INTRO`, keeps `- a`/`- b` but not the line after them, ends with `Done when: …`; no reasons block without the marker.
- `runGitCommand`: real `git --version` in a temp dir → exit 0 with output; `git rev-parse HEAD` outside a repo → non-zero code with stderr text. All in `os.tmpdir()` temp dirs, no network.

**Verification:**
- `npx vitest run test/agents/surgeon-memory.test.ts` — 10/10 passed
- `npx tsc --noEmit` — clean
- `npm run build` — exit 0
- `npm test` — 1764 tests passed (50 files), 0 skipped
- `npm run test:coverage` — passed; `src/agents/surgeon.ts` at 95.5% lines / 86.03% branches / 98.05% functions (overall 94.61% lines, above the 80% bar)