Done. Job J08 is complete — the fix is in the worktree, uncommitted, for the Surgeon.

## What was done

**Fix** (`lib/auth.js` line 64, one line, +1/−1): added a zero-width negative lookbehind to the digest-challenge parser regex:

```js
var re = /(?<![a-z0-9_-])([a-z0-9_-]+)=(?:"([^"]+)"|([a-z0-9_-]+))/gi
```

**Why this is safe (behavior-preserving for any input):**
- A match can only ever succeed at the start of a maximal key-run: inside a run, every shorter key prefix is followed by a key char, never `=`, so the engine's backtracking never changes the outcome — it only re-processes the run at each start position (the quadratic "Move" pattern scslre flagged). The lookbehind gates matching to run starts, which is provably the same set of matches/spans/captures.
- Verified empirically: **202,801-case differential test** (200k random + exhaustive to length 4 over an alphabet including `"`, `=`, key chars, and the `i`-flag Unicode corners U+212A/U+017F/U+0131) — **0 mismatches** between old and new parse results.
- Adversarial input (`30k×'a'` + `!`): original 989 ms (quadratic) → new 0 ms (linear).

**Why SonarQube S8786 will be clear:** Per SonarSource (SonarJS PR #7257), S8786 runs the **`scslre`** analyzer on each regex literal and reports non-exponential super-linear cases. I ran the real analyzer (scslre 0.3.0): original → 1 report (`Move`, non-exponential); new regex → **0 reports**.

## Checks run
- `tests/test-digest-auth.js` (the test file covering the change): **15/15 pass**
- `standard lib/auth.js`: **exit 0** (only pre-existing file-wide warnings, none from this change)
- `node --check lib/auth.js`: OK
- No suppression comments added; no hash/cipher/algorithm touched (MD5 digest logic untouched); no test files changed.

## Left for others
- Not committed (per instructions — Surgeon commits). `git status` shows only ` M lib/auth.js`.
- Full suite not run (per instructions — Verifier runs it). `node_modules` was installed in the worktree (gitignored) to run the covering test.