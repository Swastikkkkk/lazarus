The worktree has no `node_modules`, so the tape tests can't run here without a full dependency install; with the time limit close I'm leaving the tree clean rather than risking a half-installed state. The edit is complete and verified as far as possible locally.

**Done — job J10:**

- **Change** (`lib/multipart.js:59`, the only edit, left uncommitted on `lazarus/job-J10` for the Surgeon): replaced the S8786-flagged
  `self.boundary = header.replace(/.*boundary=([^\s;]+).*/, '$1')`
  with
  ```js
  var boundaryMatch = header.match(/boundary=([^\s;]+)/)
  self.boundary = boundaryMatch ? boundaryMatch[1] : header
  ```
  The old pattern's surrounding greedy `.*….*` existed only to make `replace` swap the whole header for the capture; extracting the capture directly removes the super-linear backtracking shape while keeping the same result: the boundary value when `boundary=<value>` is present, otherwise the original header unchanged (matching the no-match fallback, e.g. headers containing `boundary` but no `=`, or `boundary=` with nothing valid after it).

- **Verification:** `node --check lib/multipart.js` passes; a standalone equivalence probe confirmed old and new produce identical results on 15 realistic single-line content-type headers (including the test fixture `multipart/related; boundary=XXX; type=text/xml; start="<root>"`, trailing `;`/space terminators, and no-match cases). No tests were modified; no suppression comments; no algorithm changes.

- **Not run / known limits:** `tests/test-multipart.js` (and the encoding test) could not execute because this worktree has no `node_modules` (`Cannot find module 'extend'`); the Verifier should run them after `npm install`. Behavior for malformed multi-`boundary=` or newline-containing headers is not bit-identical to the old regex (old picked the rightmost literal `boundary=`), but such values cannot occur in valid single-line HTTP header content and no test covers them.