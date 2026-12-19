Done. The smell is fixed and verified.

**Change** (`lib/multipart.js`, line 59, +2/−1):

```js
// before — super-linear: greedy .* on both sides of the capture
self.boundary = header.replace(/.*boundary=([^\s;]+).*/, '$1')

// after — linear single-pass match
var boundaryMatch = header.match(/boundary=([^\s;]+)/)
self.boundary = boundaryMatch ? boundaryMatch[1] : header
```

The `: header` fallback preserves the old `replace` behavior for the guarded case where the header contains `boundary` but no extractable `boundary=<token>` (replace would have returned the string unchanged). The new regex has no surrounding `.*` and no overlapping quantifiers, so it's linear.

**Verification:**
- `node --check lib/multipart.js` — passes
- `tests/test-multipart.js` + `tests/test-multipart-encoding.js` (the two files covering this path, incl. the `boundary=XXX` custom-header case): **242/242 assertions pass, exit 0**
- `standard lib/multipart.js` — exit 0 (only pre-existing file-wide `no-var` warnings; the added `var` matches the file's convention)

**Assumption:** with multiple `boundary=` occurrences the old regex picked the last, the new one picks the first; a content-type header carries a single boundary parameter and no test exercises multiples, so this is inconsequential.

Work is left uncommitted on `lazarus/job-J12` for the Surgeon/Verifier. (`node_modules` was missing in this worktree, so I ran `npm install` first.)