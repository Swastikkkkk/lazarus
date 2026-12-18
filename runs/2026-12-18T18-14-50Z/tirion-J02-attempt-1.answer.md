Done — the done condition holds. Summary for the Surgeon:

## What was done
- **Diagnosis**: The tree's only cross-spawn was **4.0.2** (the newest 4.x) via `nyc@14.1.1 → foreground-child@1.5.6 → cross-spawn@^4.0.0`. Verified with 3 `npm view` lookups: **nyc 14.1.1 is already the newest 14.x** (the current major), and no nyc 14.x can reach a cross-spawn beyond 4.x — so upgrading nyc alone cannot clear the advisory, and audit's suggested "fix" (cross-spawn 3.1.0) is the prohibited downgrade.
- **Fix** (per the job's fallback: package not listed in package.json → npm overrides entry): added to `package.json`:
  ```json
  "overrides": { "cross-spawn": "^7.0.5" }
  ```
  nyc stays `^14.1.1` (newest in the current major). This upgrades cross-spawn to **7.1.2** (`npm ls` shows `cross-spawn@7.1.2 overridden`) — an upgrade, not a downgrade. cross-spawn's `spawn()` API is compatible across 4→7, and its only consumer is foreground-child.
- **Install**: `npm install` needed `--legacy-peer-deps` (ERESOLVE: karma-tap vs karma 6 peer conflict — the repo's documented workaround). Two installs used: baseline, then with the override. `package-lock.json` was created/updated by npm (it's git-ignored here, so only `package.json` is the committable change).

## Verification
- **Done condition met**: `npm audit` reports **no advisory for cross-spawn** (`vulnerabilities['cross-spawn']: NONE`). The 48 remaining audit findings are other packages (uglify-js, uuid, etc.) — outside this job's scope, untouched.
- Smoke: `nyc --version` → 14.1.1 loads fine with the overridden cross-spawn.
- No source files touched; no tests run (none cover a dependency-manifest change; the Verifier runs the suite).

## State left for the Surgeon
- Uncommitted: `package.json` (the overrides entry). Nothing else to stage; no commit made, per instructions.
- Assumption: "newest version in the current major that clears the advisory" was unachievable via nyc alone (proved above), so the job's sanctioned overrides path was used, targeting the newest patched cross-spawn (7.x line).