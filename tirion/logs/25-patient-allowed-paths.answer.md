Done — full suite green. Summary:

**What changed** (6 files, all within the allowed scope; no commit made, per the standing rule that the workflow commits):

- **`src/policy/codegen-policy.ts`** — `CodegenPolicyInput` now carries `baseTrackedFiles` (patient files tracked at the job's base commit) and optional `env`. The `allowed-paths` rule was rewritten:
  - Always rejected regardless of the list: anything under `.github/` or `node_modules/`, any path containing `..`, and any new (untracked) root dot-file like `.verify-install`.
  - Otherwise allowed when tracked at base, or new in a directory that already held tracked files at base, or root `package.json`/`package-lock.json`.
  - `LAZARUS_ALLOWED_PATHS` (comma-separated prefixes) replaces the tracked-file rule when set to a non-empty value; unset falls back to the tracked-list rule.
  - Rejection detail is one sentence naming the file and rule: `File <path> breaks allowed-paths: <reason>.` All other policy rules untouched.
- **`src/agents/verifier.ts`** — `runCodegenPolicyCheck` now runs `git ls-tree -r --name-only HEAD~1` in the job worktree via the injected `GitRunner` (no real git in unit tests), passes the list plus `env` into the policy, and fails the check with `git ls-tree failed` through a new `failedPolicyCheck` helper if the command fails.
- **`test/policy/codegen-policy.test.ts`** — base input switched to a patient tracked list (`index.js`, `package.json`, `lib/`, `tests/`); covered scenarios: tracked `lib/` file passes, new `tests/` file passes, new root dot-file fails (even with `LAZARUS_ALLOWED_PATHS` covering it), `node_modules/` and `..` fail, `.github/` fails even when tracked at base, `LAZARUS_ALLOWED_PATHS` overrides both ways, and the Lazarus layout passes when its own tracked list is given.
- **`test/agents/verifier.test.ts`** — `fakeGitRunner` answers the new `ls-tree` call, so all existing verifier tests exercise the tracked-list injection.
- **`README.md`** — one bullet documenting `LAZARUS_ALLOWED_PATHS` (and "Three" → "Four" environment variables so the section stays truthful).

**Checks:** `npx tsc --noEmit` clean; full suite `npx vitest run` — **394 passed, 0 failed** (18 files). The vitest GitHub-reporter EROFS warning on stderr is environmental (read-only runner temp dir), not a test failure.

**Not run / remaining:** `npm run test:coverage` was not executed before the time limit; the touched files are fully exercised by the passing tests, but coverage percentages for `codegen-policy.ts`/`verifier.ts` are unverified. The diff is roughly +115/−21 lines, within the 250-line budget.