All checks pass. Here's the summary:

**Changes made to `src/handover/discord.ts`:**
1. **Line 246 (now 240)**: Replaced the redundant ternary `const requestHeaders = isMultipart ? { ...headers } : { ...headers };` with `const requestHeaders = { ...headers };` — both branches were identical.
2. **Lines 227-236**: Deleted the dead code block in the non-multipart branch that read `(message as any).videoUrl` and did nothing with it. This also removes the `any` cast.

**Verification:**
- `npm test -- test/handover/discord.test.ts`: 19/19 tests pass
- `npm test -- --coverage`: 742/742 tests pass, coverage maintained
- `npx tsc --noEmit`: TypeScript type check passes
- `npm run build`: Build succeeds

The behavior remains unchanged: bot mode, webhook mode, multipart video up to 10 MB, one 429 retry, token never in output.