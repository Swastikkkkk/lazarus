Done. Everything passes.

**Added**
- `src/bot/discord.ts` — `handleDiscord(request, env, deps)`: Ed25519 verification over `timestamp + raw body` (public key from `DISCORD_PUBLIC_KEY`, 64 hex chars wrapped as SPKI DER, `verify(null, …)` since Ed25519 takes no hash), 401 on missing/bad signature or key, `{"type":1}` for PING, type 2 → `runCommand` with the name, the `hours` integer option, `member.user.id`/`user.id` and `DISCORD_ALLOWED_USER_IDS`, answered as `{"type":4,"data":{"content":text}}`, 400 otherwise.
- `src/bot/slack.ts` — `handleSlack`: constant-time `v0=` HMAC-SHA256 check with a 5-minute freshness window (401 on any failure), form body parsed into command / hours / `user_id`, `SLACK_ALLOWED_USER_IDS`, reply `{"response_type":"in_channel","text":…}`.
- `src/bot/register-discord.ts` — PUTs the four global commands (status, report, goodnight with the optional integer `hours` 1–7, wakeup), injectable fetch, prints names + status only; `npm run bot:register` added.
- `api/discord.js`, `api/slack.js`, `public/index.html`, `vercel.json`.
- `test/bot/discord.test.ts`, `test/bot/slack.test.ts`, `test/bot/register-discord.test.ts` — real Ed25519 keypair and test signing secret made in-test, fake `runCommand`, covering PING, options/user id pass-through, bad/missing headers 401, stale Slack timestamp 401, empty text → status, unknown type 400, and that no token or secret ever appears in output.

Nothing else changed. No secrets, no ignore/suppression markers, no skipped tests, and no commit was made (the workflow commits).

**Checks**: `npm run build` 0, `npx tsc --noEmit` 0, `npm run test:coverage` 0 — 33 files, **1269 tests passed, 0 skipped**. Coverage: `src/bot` 98.06% lines (95.16% stmts, 86.2% branch), repo overall 97.15% lines, above the 80% threshold.

One fix during the run: the Discord `verify` call first passed `"sha256"`, which Ed25519 keys reject, so every request fell through to 401; it now passes `null`.