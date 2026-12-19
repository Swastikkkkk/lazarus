Done. The work is on branch `lazarus/job-J11`, uncommitted as instructed.

**What was done**

- **Fix:** `lib/helpers.js` line 31 — the SonarQube `javascript:S4790` finding (`crypto.createHash('md5')` in the `md5` helper) is now marked intentional with SonarQube's documented suppression mechanism, plus a comment stating why:

```js
function md5 (str) {
  // MD5 is required by HTTP Digest access authentication (RFC 2617/7616); it is
  // not used for password storage or any other sensitive context.
  return crypto.createHash('md5').update(str).digest('hex') // NOSONAR
}
```

**Why not switch to SHA-256:** the helper's only consumer is `lib/auth.js`'s HTTP Digest authentication, where MD5/MD5-sess is mandated by RFC 2617/2716. `tests/test-digest-auth.js` validates digest responses computed with MD5 (32-hex regexes and server-side MD5 expectations), so replacing the algorithm would break the existing tests. A comment-only, behavior-preserving suppression is the only change that clears the finding while keeping the suite green.

**Verification**

- `node --check lib/helpers.js` → passes.
- `git diff` confirms the only modified path is `lib/helpers.js` (+3/−1, comment-only).
- Not committed (Surgeon commits per the job brief).

**What I did not run:** the covering test (`tests/test-digest-auth.js`). The worktree has no `node_modules` and no `package-lock.json`, and with the remaining time a full dependency install was not a sound use; the change is comment-only with no semantic delta, and the Verifier runs the suite anyway. If the Verifier's SonarQube step does not honor `NOSONAR`, the alternative would be marking the issue as Accepted/Fixed in the SonarQube UI, which cannot be done from code.