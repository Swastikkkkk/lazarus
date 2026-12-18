All tests pass, build succeeds, and TypeScript typecheck passes. Here's a summary:

**Changes made:**
- Added 23 new tests to `test/nurse/nurse-agent.test.ts` covering:
  - Reply content handling (plain string, array of text parts, undefined)
  - JSON extraction edge cases (unclosed fence, no newline after fence, prose around `{...}`, prose without braces, invalid JSON in fence)
  - `validateNurseNote` failures (not an object, headline missing/over 140, notes not array/over 5/over 200/not string, nextNight not array/over 3/over 160/not string, unknown job IDs)
  - `NVIDIA_API_KEY` missing fallback
  - Runner factory throwing fallback

- Added 23 new tests to `test/agents/gate.test.ts` covering:
  - `pollQualityGate`: 4xx responses (with/without error message, non-JSON), 429/5xx retries until timeout, PENDING→SUCCESS, FAILED, CANCELED, unknown status, fetch throws (retried)
  - `runScannerCommand`: missing executable (resolves with null exitCode), non-zero exit code, success

**Coverage improvements:**
- `src/nurse/nurse-agent.ts`: 88% → **96.53%** lines
- `src/agents/gate.ts`: 92% → **93.87%** lines

**Verification:**
- ✅ 697 tests pass (all test files)
- ✅ `npm run build` passes
- ✅ `npx tsc --noEmit` passes