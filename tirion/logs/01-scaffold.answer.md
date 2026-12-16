Scaffold complete. All checks pass.

**What I built**
- `package.json` — name `lazarus`, Apache-2.0, ESM, node >=22, scripts `build`/`test`/`test:coverage`; dependencies on all three `@future-agi` packages (omega-core, omega-sdk, omega-memory), vitest + @vitest/coverage-v8 + typescript as devDependencies
- `tsconfig.json` — strict, NodeNext, outDir `dist`
- `vitest.config.ts` — v8 coverage provider, reporters `text` + `lcov`, output in `coverage/`, 80% line threshold enforced
- `src/config.ts` — reads/validates `TARGET_REPO_URL` (required, clear error when missing) and `TARGET_BRANCH` (defaults to `main`); no hardcoded repo URL
- `src/state/checkpoint-store.ts` — one record per (job, step) with status/commitSha/timestamp; `markStep`, `isDone`, `lastUnfinished`, `load`/`save`; writes `runs/state/night.json` write-then-rename on every change, reloads on start (`CheckpointStore.open`); missing/corrupt/unreadable files start empty and report via `loadIssue` + `onRecoveryIssue` instead of crashing
- `src/log/jsonl-logger.ts` — JSONL events (ts, agent, event, optional job/detail) to `runs/<run-start>.jsonl` plus a readable `.log` in parallel, run-start stamp fixed at construction (e.g. `2026-12-19T21-04-11Z`), creates `runs/` if missing
- `test/` — 22 unit tests across config, checkpoint-store and jsonl-logger (using temp dirs rather than mocking fs)
- `sonar-project.properties` — projectKey `Swastikkkkk_lazarus`, org `swastikkkkk`, sources `src`, tests `test`, lcov at `coverage/lcov.info`

**Verification** — `npm run build` ✅, `npm test` ✅ 22/22, `npm run test:coverage` ✅ exit 0: **100% line coverage** on `src/` (96% branch), `coverage/lcov.info` produced. Only new files are the scaffold ones (`git status` confirms `.github/`, `.gitignore`, `.env.example` untouched); no commit made, per instructions.

**Omega packages** — all three exist on npm; nothing missing.

One note: locally vitest's auto GitHub Actions reporter can't write the step summary in this sandbox (read-only path) — harmless noise here; on a real CI runner that file is writable and tests still exited 0 either way.