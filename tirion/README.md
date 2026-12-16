# How Tirion builds Lazarus

Every line of Lazarus's code is written by [Tirion](https://tirioncode.com), Sonar's coding agent.

- `prompts/`: one file per build step, in order. Pushing a new prompt to `main` starts the `tirion` GitHub Actions workflow.
- The workflow runs `tirion --prompt` headless on NVIDIA's free OpenAI-compatible API (key from the `NVIDIA_API_KEY` secret), then commits what Tirion wrote as `tirion: <prompt name>`.
- `logs/`: for each prompt, the run status, Tirion's final answer, its full JSONL event stream (gzipped) and the tail of stderr.

The workflow file itself and these docs are the only hand-written scaffolding.
