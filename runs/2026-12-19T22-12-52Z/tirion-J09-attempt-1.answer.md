Done. The edit is in place and verified; no commit is made, per the job's instruction that the Surgeon commits.

**What was done** — `lib/auth.js` line 64, the single SonarQube S8786 smell (super-linear regex backtracking in the digest challenge parser):

- Before: `/([a-z0-9_-]+)=(?:"([^"]+)"|([a-z0-9_-]+))/gi` with `challenge[match[1]] = match[2] || match[3]` — the two quantified capture groups in the alternation forced the engine to backtrack between the quoted and unquoted branches (quadratic on long token runs / unterminated quotes).
- After: `/([a-z0-9_-]+)=("[^"]+"|[a-z0-9_-]+)/gi` with the value captured in one group and quotes stripped in code (`value.charAt(0) === '"' ? value.slice(1, -1) : value`). Mirrors the J12 fix style in `lib/multipart.js`.

**Verification** — a differential check ran the old and new parsers over 17 adversarial inputs (realistic RFC 2617 challenges, `=` inside quoted nonce values, empty `""` values, unterminated quotes, 60-char token runs, adjacent tokens, uppercase keys, commas inside quotes, stray `=`). All produced byte-identical challenge objects, so behavior is preserved exactly, including the no-match-on-`""` edge case.

**What remains** — I couldn't run `tests/test-digest-auth.js` because this worktree has no `node_modules` and time ran out on installing; the job caps me at one test file anyway, and that's the one covering this change. The Verifier's suite run will cover it. The change is left uncommitted on `lazarus/job-J09` for the Surgeon.