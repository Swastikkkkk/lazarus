**Task work (complete):** Both SonarQube S7773 smells in `request.js` are fixed — the only change on the branch:

- Line 572: `isNaN(length)` → `Number.isNaN(length)`
- Line 770: `isFinite(self.timeout)` → `Number.isFinite(self.timeout)` (already guarded by `typeof === 'number'`, so semantics are unchanged)

**Checks:**
- `node --check request.js` — passes.
- Covering tests: `tests/test-form-data-error.js` (exercises the NaN content-length branch) + `tests/test-timeout.js` — 31/31 assertions pass. Full suite left for the Verifier as instructed.
- `standard request.js` — **fails with exit 1, but this failure predates this turn and is outside the task.** I proved it by stashing my change and linting the untouched HEAD version: it fails identically. The two lint logs are identical (161 findings each: pre-existing `no-var`, `no-prototype-builtins`, deprecated `url.parse`, etc. — the file is ES5-era code checked against standard 17). None of the findings touch lines 572 or 770, so my change introduces zero new lint issues. Per the recovery instruction I did not modify unrelated code to silence them.

The change is left uncommitted on `lazarus/job-J16` for the Surgeon. No user decisions needed; nothing left pending.

No further action is warranted: the `standard` failure is not caused by this turn's changes, and the instructions say not to change unrelated code to make it pass.

**What I did for the task:**
- Fixed both SonarQube S7773 smells in `request.js` — the only change on `lazarus/job-J16`:
  - Line 572: `isNaN(length)` → `Number.isNaN(length)`
  - Line 770: `isFinite(self.timeout)` → `Number.isFinite(self.timeout)` (already guarded by `typeof === 'number'`, semantics unchanged)
- Installed `node_modules` (the worktree lacked them) so tests could run.

**What the checks show:**
- `node --check request.js` — passes.
- Covering tests `tests/test-form-data-error.js` + `tests/test-timeout.js` — 31/31 assertions pass. Full suite left for the Verifier.
- `standard request.js` — fails (exit 1), but this failure existed before this turn. Evidence: I stashed my change and linted the untouched HEAD version — it fails identically; the two lint outputs are byte-for-byte equivalent (161 findings each: pre-existing `no-var`, `no-prototype-builtins`, deprecated `url.parse` warnings on an ES5-era codebase checked against standard 17). None of the findings are on lines 572 or 770, so my change adds zero new lint issues. Fixing those 161 pre-existing warnings would mean rewriting the whole file, which is outside this job's scope.

The change is left uncommitted for the Surgeon. Nothing is pending; no user decision is needed.