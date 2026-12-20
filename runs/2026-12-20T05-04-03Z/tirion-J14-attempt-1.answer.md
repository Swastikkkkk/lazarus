Both S7773 smells fixed in `request.js`; work left on `lazarus/job-J14` for the Surgeon to commit:

- **L572**: `!isNaN(length)` → `!Number.isNaN(length)` — `length` comes from `form.getLength`'s callback and is only inspected when `err` is falsy, i.e. it is a number, where the two behave identically.
- **L770**: `isFinite(self.timeout)` → `Number.isFinite(self.timeout)` — already guarded by `typeof self.timeout === 'number'`, so the replacement is exactly equivalent for every input.

Verification: `node --check request.js` passes; grep confirms these were the only two `isNaN`/`isFinite` occurrences in the file, so no other S7773 hits remain. No tests, hashes, or suppressions touched. Test files were not run: this worktree has no `node_modules` (request.js can't even `require` — `Cannot find module 'aws-sign2'`), matching the known worktree limitation, so the Verifier's full run is the covering check.