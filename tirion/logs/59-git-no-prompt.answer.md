All checks pass. The implementation is complete:

**Changes made:**

1. **`src/agents/surgeon.ts`** - Added `gitCommandEnv(home: string | undefined): NodeJS.ProcessEnv` helper that returns:
   - `PATH: "/usr/local/bin:/usr/bin:/bin"`
   - `GIT_TERMINAL_PROMPT: "0"`
   - `GIT_ASKPASS: ""`
   - `SSH_ASKPASS: ""`
   - `GCM_INTERACTIVE: "never"`
   - `HOME` (when `home` is defined)

2. Modified `runGitCommand` to use `gitCommandEnv(process.env.HOME)` and added:
   - `timeout: 600000` (10 minutes)
   - `killSignal: "SIGTERM"`
   - Timeout handling that resolves with `exitCode: null` and stderr saying "git command timed out after 10 minutes"

3. **`test/agents/surgeon.test.ts`** - Added two tests:
   - `gitCommandEnv returns non-interactive env without HOME`
   - `gitCommandEnv includes HOME when provided`

**Verification:**
- All 31 surgeon tests pass
- Full test suite: 621 tests pass
- `npx tsc --noEmit`: no type errors
- `npm run test:coverage`: passes with full coverage

The changes are minimal (under 60 lines) and focused only on `src/agents/surgeon.ts` and `test/agents/surgeon.test.ts` as requested.