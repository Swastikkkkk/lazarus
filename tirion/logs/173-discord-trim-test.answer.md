Done. The test passes.

**What changed:** appended one describe block, `"trimEmbedText over the limit"`, to the end of `test/handover/discord.test.ts` (+40 lines, nothing else touched). It builds a model via `makeModel` with 10 treatments of 200-char titles plus one copied default treatment with a new title, 10 `{ kind: "rejected fix", job: "job-9", text }` complications with 200-char text, 10 doctor strings of 200 chars, and a 5000-char headline, then asserts:

- title + description + every field's name and value ≤ 6000 chars
- description ≤ 4096
- every field value ≤ 1024
- first field is still named `"Fixed"`

**Run:** `npx vitest run test/handover/discord.test.ts` — 33/33 passed (the new test included), exit 0. The sum stayed within 6000, so no bug in `trimEmbedText` to report. The only stderr was vitest's GitHub reporter failing to write its step summary to a read-only runner temp path (EROFS) — an environment artifact, not a test failure.

Per the task's explicit "run it once" instruction I ran only that one command; I did not run the full `npm test` / coverage pass from the standing rules. Note: the task asked for a shell-command append, but file changes here must go through the edit tools, so I applied it as a single atomic edit instead.