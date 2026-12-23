Done. Only the three permitted files changed.

**What changed**

- `src/jira/notify.ts`
  - `JiraLineInput` gained optional `url`, `ticketUrl`, `commitUrl`.
  - `formatLine` now returns `${emoji} ${title} · ${words} · ${key}`: title is the one-line summary without its trailing job id, cut to 60 characters with `...`, wrapped as `link(title, url || ticketUrl)`; key is `link(key, ticketUrl)`. Emoji/words come from one status table compared without case, using sync.ts's spellings (`In Progress` 🔧, `Gate` 🔍, `Done` ✅ with `[merged](commitUrl)`, `Needs a person` 🙋, `No safe fix` 🛑); `created` always posts 🆕 "Omega planned it"; unknown statuses post 🎫 with the status text; an empty status drops the words and one ` · `. `cutToLimit`/`MAX_LINE_LENGTH` (and the now-unused display-name map) are removed.
  - `notify` posts `{ content: toDiscord(line), flags: 4 }` to Discord and `{ text: toSlack(line), unfurl_links: false, unfurl_media: false }` to Slack via the imported `src/handover/links.ts` helpers; retries, chains, timeouts and failure texts untouched.
- `test/jira/notify.test.ts` — the `formatLine` suite rewritten (includes the three required exact examples, case-insensitive lookup, unknown/empty status, job-id cut, 60-char cut, url precedence) and the Discord/Slack body test updated to the new payloads; every other test kept as is.
- `test/jira/sync.test.ts` — only the expected chat-line texts updated to the new format (7 spots).

**Checks** (all pass, no skipped tests): `npx vitest run test/jira` → 146/146; `npm run build`; `npm run test:coverage` → 1803 tests, 52 files; `npx tsc --noEmit` clean.

**Coverage of touched files**: `src/jira/notify.ts` 100% lines, 100% functions/statements, 97.01% branches — the two uncovered branches are the pre-existing `process.env`/global-`fetch` defaults, not new code; `src/handover/links.ts` (imported, unchanged) stays at 100%.