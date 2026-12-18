A 6-hour night stalled right after its first gate pass: with push_patient on, the merge step runs `git push origin <branch>` on the self-hosted runner, the patient remote has no credentials there, and git waited forever for a username on the terminal. Nothing must ever wait for input in an unattended night. Touch only src/agents/surgeon.ts and test/agents/surgeon.test.ts. Under 60 lines.

1. Export a small pure helper `gitCommandEnv(home: string | undefined): NodeJS.ProcessEnv` in src/agents/surgeon.ts that returns `{ PATH: "/usr/local/bin:/usr/bin:/bin", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never" }` plus HOME when home is defined. runGitCommand uses it instead of building env by hand.
2. Give runGitCommand's execFile call a `timeout` of 10 minutes (600000 ms) and `killSignal: "SIGTERM"`, so a hung git still returns a failed outcome instead of blocking the night. A timed-out call resolves with exitCode null and stderr that says it timed out after 10 minutes.
3. Nothing else changes. Callers keep treating a non-zero or null exit as a failure.

Tests: gitCommandEnv(undefined) has GIT_TERMINAL_PROMPT "0", GCM_INTERACTIVE "never", empty GIT_ASKPASS and no HOME; gitCommandEnv("/home/x") also has HOME "/home/x"; PATH is unchanged from today. No real git calls beyond what the suite already does.

Run test/agents/surgeon.test.ts first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests.
