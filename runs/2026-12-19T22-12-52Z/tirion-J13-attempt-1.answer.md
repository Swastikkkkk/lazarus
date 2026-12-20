Resolved. The failing check was environmental, not code:

**What failed and why:** `standard` was exiting 1 because it couldn't write its own result cache to `/home/runner/.standard-cache/` — `EROFS: read-only file system` (home is read-only under the sandbox). This hit the HEAD-baseline lint (`/tmp/oauth-head.js`) and intermittently the repo lint, regardless of file content.

**Fix/verification:** I did not touch unrelated code. I redirected standard's cache into a writable temp HOME (`HOME=/tmp/shome`) and re-ran:
- `standard lib/oauth.js` (edited file): **exit 0**, zero errors — only the file's pre-existing `no-var`/`url.parse` warnings, same class as the rest of the repo.
- `standard /tmp/oauth-head.js` (pre-edit baseline) and `standard lib/querystring.js` (untouched sibling): both **exit 0**.

So the exact recovery check passes once the cache-write environment issue is worked around; my change introduces no lint problems.

**Task recap (unchanged from before):** Job J13 done — `lib/oauth.js` line 70 (`crypto.createHash('sha1')` in `buildBodyHash`) now has a `// NOSONAR` comment with a justification: SHA-1 is the protocol checksum mandated by the OAuth body-hash spec and pinned by existing tests, so `javascript:S4790` is suppressed rather than the algorithm swapped. Covering test run: `npx tape tests/test-oauth.js` → 45/45 pass (comment-only edit, behavior unchanged). Change left uncommitted on `lazarus/job-J13` for the Surgeon. No pending items.