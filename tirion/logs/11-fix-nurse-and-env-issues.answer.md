All nine items are fixed, in code only:

1. **`src/nurse/morning.ts:106` (S2871)** — `stamps.sort()` now uses a compare function: `stamps.sort((a, b) => a.localeCompare(b)).at(-1)`.
2. **`src/nurse/proof.ts` (S8786, 7 regexes)** — the three URL regexes (`https`, `git@host:path`, `ssh://`) dropped the ambiguous lazy `(.+?)\/*$` tail for a linear anchored `(.+)$`, with trailing-slash trimming moved into a linear character helper `trimTrailingSlashes()`; the three `replace(/\/+$/...)` calls and the `/^\/+|\/+$/g` call were replaced by `trimTrailingSlashes()` / `trimEdgeSlashes()` loops. No nested/overlapping quantifiers or ambiguous alternation remain; `stripGitSuffix`'s `/\.git$/i` and the `/^\d+$/` run-id check were not flagged and stay.
3. **`src/agents/surgeon.ts:214` (S4036)** — `runGitCommand` no longer spreads `process.env`: the env object is built explicitly with `PATH` from `fixedCommandPath()` and `HOME` copied only when set.

No suppressions, no tsconfig/vitest/Sonar changes, no new dependencies, nothing under `.github/`, no commit.

**Verification:** `npm run build` and `npm test` pass — **208 tests, 14 files, all passing** — and `npm run test:coverage` passes its thresholds. Coverage: **src/nurse 92.47% lines** (per-file range 83.1–97.7%; the configured 85% nurse bar is enforced and green), **surgeon.ts 82.49% lines**.

**Test assertions changed:** none — every existing test passes unmodified. One non-tested edge case shifts slightly: a URL whose path after the host is only slashes (e.g. `https://host//`) now trims to a single slash instead of preserving one, which matches the function's documented intent; no test exercises that input.