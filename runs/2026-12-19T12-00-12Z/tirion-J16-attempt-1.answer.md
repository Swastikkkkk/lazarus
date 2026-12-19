Both checks re-run and compared directly:

**Task change (kept as-is):** `lib/oauth.js` lines 82-84 — `concatParams`'s bare `.sort()` replaced with an explicit `String(a).localeCompare(String(b))` comparator, satisfying SonarQube javascript:S2871. Covered by `tests/test-oauth.js`: **45/45 pass** (run via `NODE_PATH` against the checkout's installed deps, since this worktree has no `node_modules`).

**The `standard` check failure is pre-existing, not caused by this turn's change.** Evidence:
- The repo pins `standard@17.1.2` (package.json:76); the binary I ran is exactly 17.1.2 — same version `npm run lint` would use.
- I linted the pristine `HEAD:lib/oauth.js` via `--stdin` and the modified file: both exit 1 with the **identical 31 findings** — 30 `no-var` warnings plus one `n/no-deprecated-api` error (`url.parse`, line 137 of the original file). The only diff between the two runs is the file-path label.
- My edit adds no `var`, no deprecated API; it introduces zero new findings.

Per the recovery guidance, I did not touch the unrelated pre-existing `var`/`url.parse` issues — fixing them would mean rewriting the whole file and is outside job J16's scope (SonarQube S2871 only). The Verifier's full-suite run will see the same pre-existing lint state as on master; the oauth tests covering the changed code pass.