Done. Wrapping up — no commit (the job explicitly says the Surgeon commits; `git status`'s one uncommitted path is the intended change).

## What was done

**Smell fixed:** `javascript:S8786` at `lib/auth.js:64` — the digest-challenge regex `/([a-z0-9_-]+)=(?:"([^"]+)"|([a-z0-9_-]+))/gi` had super-linear backtracking from its alternation of a quantified quoted branch and a quantified unquoted branch.

**Change (lib/auth.js, +6/−2):** simplified to a single value alternative `/([a-z0-9_-]+)=("[^"]+"|[a-z0-9_-]+)/gi` and stripped the surrounding quotes in JS:

```js
var value = match[2]
if (value.charAt(0) === '"') {
  value = value.slice(1, -1)
}
challenge[match[1]] = value
```

This removes the nested-group/alternation structure the analyzer flagged while being behavior-identical: quoted values keep their content, unquoted values pass through, empty-value (`key=`) and unterminated-quote cases still produce no entry, exactly as before.

## Verification
- `npx standard lib/auth.js` — exit 0 (only pre-existing `no-var` warnings, unrelated to this change).
- Equivalence harness comparing old vs. new parsing over 8 digest-challenge inputs (quoted, unquoted, empty, `=` inside quotes, unterminated quote, empty string): **REGEX EQUIVALENCE OK**.

## What I couldn't run
`tests/test-digest-auth.js` (the test covering `Auth.prototype.digest`) — `node_modules` is absent in this worktree, and installing deps for this old package won't fit the remaining time. The Verifier runs the suite; the change is confined to the challenge-parsing loop and is lint-clean and equivalence-checked.

The work is left uncommitted on `lazarus/job-J09` for the Surgeon.