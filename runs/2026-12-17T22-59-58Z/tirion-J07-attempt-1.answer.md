**Could not complete: the done condition is unachievable by any version change — no patched elliptic release exists.**

**What I found (evidence):**
- elliptic is transitive here (browserify@13 → crypto-browserify → browserify-sign / create-ecdh). The tree already resolves to **elliptic@6.6.1 — the latest version published on npm** (registry queried live: `latest: 6.6.1`, published 2024‑11‑13; versions end there).
- The only remaining elliptic advisory is **GHSA-848j-6mx2-7j84 / CVE-2025-14505** ("Uses a Cryptographic Primitive with a Risky Implementation", low). Per the GitHub advisory DB it affects **all versions ≤ 6.6.1 with "Patched versions: None"**, and the upstream issue (indutny/elliptic#321) confirms it is still unfixed in 6.6.1 and unpublished; a fix commit exists on GitHub (77ef625, Oct 2026) but has never been released to npm.
- `npm audit` therefore flags `elliptic *` no matter what package.json says: there is no version that clears it. `npm audit fix` cannot help (its dry-run here dies on the repo's pre-existing karma↔karma-tap peer conflict, which is why installs need `--legacy-peer-deps`).

**State of the worktree:** clean — I made no edits to tracked files. Installing was done with `npm install --legacy-peer-deps` (only node_modules/, gitignored; no package-lock.json in this repo — it's gitignored). Nothing to commit.

**What would clear it** (for the Verifier/job author to decide):
1. Wait for/point overrides at an upstream release > 6.6.1 once indutny publishes the fix (a plain `"overrides": {"elliptic": "^6.7.0"}` in package.json will do it), or
2. Use a paid NES/patched-fork package (e.g., HeroDevs) via a `npm:`-aliased override — not installable without entitlement, or
3. Accept `--omit=dev` audits (elliptic only enters via the dev-only browserify chain; production deps of `request` contain no elliptic).

I made no speculative override to a git fork: its package.json version is still 6.6.1, so `npm audit` would keep flagging it while adding a fragile install path — the job says to change only what the job needs.