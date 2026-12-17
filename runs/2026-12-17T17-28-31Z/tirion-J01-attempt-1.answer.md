Done — job J01 is complete and on the branch.

**What failed:** `npm install` exited 1 with `ERESOLVE`: root wants `karma@^3.0.0` (→ 3.1.4), but `karma-tap@3.2.1` declares peer `karma@1.x.x || 2.x.x`. npm 7+ enforces peers; this npm-6-era repo's tree was unresolvable under npm 10.

**Fix (1 file, `package.json`):**
```json
"overrides": {
  "karma-tap": { "karma": "$karma" }
}
```
This pins karma-tap's peer to the root's karma — the dependency tree otherwise stays as upstream designed it (no version bumps, no `--legacy-peer-deps` reliance).

**Verified:** `npm install` ran clean from a fresh worktree — exit 0, 114 packages funding notice only. The 73 audit findings are pre-existing `request`-era vulnerabilities; they don't affect install exit status. No karma config or test files touched.

**Committed:** `452dcd7` on `lazarus/job-J01` (worktree `worktrees/J01`); working tree clean, ready for the Verifier.