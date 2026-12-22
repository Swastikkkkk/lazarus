Tests for src/agents/surgeon.ts, part A. Add them in a new file, test/agents/surgeon-memory.test.ts. Do not change src. Start writing the file right away and run "npx vitest run test/agents/surgeon-memory.test.ts" after each group. Use temporary directories and no network.

1. readTirionSessionId(jsonlPath) is exported. Cases: a stream_header line with session_id "sess_6e22963034f4c3cc" gives it back; a missing file gives null; a file without a stream_header gives null; a broken JSON line, a JSON number and an empty line before the header are skipped; a header with id "SESS-1" or without data gives null.
2. buildResumePrompt(job) is exported. With a tirionPrompt that contains the line "The previous attempt failed for these reasons:" followed by "- a" and "- b" and then another line, the result starts with RESUME_PROMPT_INTRO, holds "- a" and "- b" and not the line after them, and ends with "Done when: " plus the done condition. Without that marker there is no reasons block.
3. runGitCommand is exported. Run it for real in a temporary directory: "git --version" gives exit code 0 and output; "git rev-parse HEAD" outside a repo gives a non-zero code and text on stderr.

Then run npx tsc --noEmit and the whole suite with coverage. Everything must pass, no skipped tests.
