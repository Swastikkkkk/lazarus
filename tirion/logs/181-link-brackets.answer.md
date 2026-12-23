All checks pass. Done — summary:

**Change:** `splitLinks` in `src/handover/links.ts` searched the closing `)` from just after `[`, so a `)` inside the label (e.g. `[Add a test (line 23)](...)`) ended the "url" early and the link was never recognized. Now the url end is searched from after `](` — only when `](` actually follows the `]` — and the doc comment notes this. No other behavior changed: non-http urls, unclosed brackets, and `[a]x(b)`-style text still fall through as text.

**Tests:** added the four required assertions to `test/handover/links.test.ts` (toSlack, toDiscord ×2, toPlain), each checking a `)` inside the label. `npx vitest run test/handover`: 130 passed.

**Verification:** `npm run build`, `npm test` (52 files, **1839 tests passed**), `npm run test:coverage` (all green), and `npx tsc --noEmit` all pass.

**Coverage of touched file:** `src/handover/links.ts` — 100% statements, branches, functions, and lines.

(The EROFS stderr in the runs is the CI summary reporter hitting a read-only temp path — environmental, exit codes were 0.) Per repo rules I did not commit; the workflow does that.