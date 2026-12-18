The SonarQube Cloud gate is red because of src/handover/discord.ts from prompt 70. Sonar reports MAJOR typescript:S3923 at line 246: `const requestHeaders = isMultipart ? { ...headers } : { ...headers };` returns the same value both ways. Fix it in the code, not with suppressions, exclusions or NOSONAR. Touch only src/handover/discord.ts and test/handover/discord.test.ts. Under 30 lines changed.

1. Replace that line with `const requestHeaders = { ...headers };`. Keep removing Content-Type for multipart.
2. Delete the dead block in the non-multipart branch that reads `(message as any).videoUrl` and does nothing with it (the `if (videoPath && videoData && videoData.length > MAX_VIDEO_SIZE ...)` block and its comments). Use no `any` in this file.
3. Behaviour stays the same: bot mode, webhook mode, multipart video up to the size limit, one 429 retry, token never in output.

Run test/handover/discord.test.ts first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
