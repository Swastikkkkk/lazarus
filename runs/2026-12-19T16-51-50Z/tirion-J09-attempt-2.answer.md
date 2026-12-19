Done. State of job J09 on `lazarus/job-J09`:

**What's on the branch** (committed as `e58d037`, worktree clean — nothing left for me to commit):
- `lib/auth.js:64` — the S8786 smell fixed by simplifying the digest-challenge regex from `/([a-z0-9_-]+)=(?:"([^"]+)"|([a-z0-9_-]+))/gi` to `/([a-z0-9_-]+)=("[^"]+"|[a-z0-9_-]+)/gi`, stripping the surrounding quotes in JS (`match[2].charAt(0) === '"'` → `slice(1, -1)`). This removes the nested capture-group/alternation structure the analyzer flagged; behavior is identical (quoted values keep content, bare values pass through, `key=` and unterminated-quote cases still produce no entry).

**Checks run this retry** (nothing further changed, so no re-run needed):
- `node --check lib/auth.js` — clean.
- `npx mocha tests/test-digest-auth.js` — the one covering test file: **15/15 pass** (exit 0). Full suite intentionally not run (Verifier's job).

**What remains / what could fail:** the final SonarQube re-scan is external and runs at the gate — I had no SonarQube access from this worktree, so "reports none of these issues in lib/auth.js" is confirmed only by the gate. The committed change is the minimal, behavior-preserving simplification the job asks for; if the gate still flags line 64, the fallback is restructuring the parse loop rather than the regex alone. Work is left on the branch for the Verifier as instructed.