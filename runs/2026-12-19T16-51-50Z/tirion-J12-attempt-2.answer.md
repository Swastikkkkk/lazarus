Done. The done condition holds; nothing further is needed on the branch.

**What was done**
- The fix was already committed at HEAD (`3f1d07c`, authored by the Surgeon): in `lib/multipart.js` line 59, the super-linear `/.*boundary=([^\s;]+).*/` was replaced with `header.match(/boundary=([^\s;]+)/)` plus a null-safe fallback. The previous attempt's failure ("file changed; final SonarQube check deferred to gate") was procedural — the final scan hadn't run — so this retry's job was to verify the committed fix actually clears `javascript:S8786`.
- Verified against the real detector: S8786 is the new SonarJS rule backed by the `scslre` analyzer (added in SonarSource/SonarJS PR #7257, Jun 2026; S5852 keeps the exponential cases). I installed `scslre` in `/tmp/j12-scslre` and ran it on both variants:
  - original `/.*boundary=([^\s;]+).*/` → report `{type:"Move", exponential:false}` (super-linear → exactly the flagged S8786 issue)
  - fixed `/boundary=([^\s;]+)/` → **no reports** (clean; control `/a+b/` is reported, matching the rule's own unit tests)
- Semantics preserved: `match` + fallback behaves identically to the old `replace(..., '$1')` (which returned the original header on no-match), including the `boundary=XXX; type=text/xml; start="<root>"` case exercised by `tests/test-multipart.js`.

**Checks run (only the covering ones, per instructions)**
- `npx tape tests/test-multipart.js tests/test-multipart-encoding.js` → exit 0, **242/242 pass**, `# ok`.
- Worktree is clean; no files created in the repo root; no commit made by me (the fix is already at HEAD for the Surgeon/Verifier).

**Remaining / assumptions**
- None blocking. The full suite and the final SonarQube scan are left to the Verifier/gate as instructed; the targeted analyzer check above is direct evidence the S8786 issue on line 59 is gone.