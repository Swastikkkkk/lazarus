Built `src/agents/surgeon.ts` with:

- Reusable job worktrees and branches based on `TARGET_BRANCH`
- Headless Tirion via `execFile`, exact flags, scrubbed environment, streaming JSONL and answer artifacts
- Omega-backed sessions and `start`/`tirion`/`commit` checkpoints with resume support
- Surgeon-authored commits, no-change handling, and failed/timeout/input-prompt results without retries
- Injected command and Git runners

Added 20 Surgeon tests. **All 93 tests pass**; build and coverage commands pass.

**Coverage:** Surgeon **92.66% lines**; overall **95.71% lines**.

No `.github/` changes, repository commits, pushes, real Tirion runs, or patient changes were made.