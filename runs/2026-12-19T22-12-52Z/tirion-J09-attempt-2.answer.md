Done. **lib/auth.js** no longer contains any regular expression for the digest-challenge parse — the S8786 smell is eliminated by construction, not by reshuffling the pattern.

**What was done**
- The gate's live SonarCloud check (verified via the public issues API) showed `javascript:S8786` still OPEN on line 64 against the previous regex reshuffle (`lastChangeAnalysisUuid` matched the failed gate's analysis), so a regex tweak was a dead end. I followed the harness's own established doctrine for this rule ("parsing that cannot backtrack" / plain string work).
- Replaced `/([a-z0-9_-]+)=("[^"]+"|[a-z0-9_-]+)/gi` + exec loop with a linear plain-string parser inside `Auth.prototype.digest`, plus a small `isChallengeChar` helper (string `indexOf`, no regex). It walks the header finding `=`, walks back over the key run, and parses quoted (`"..."`, non-empty, closing quote required) or unquoted (`[A-Za-z0-9_-]+`) values.
- Semantics preserved exactly, including the tricky edges: case-insensitive key class with case preserved, `key=""` produces no match (and scanning continues after it), unterminated quotes skip to the next `=` (so `a="x y=z` still yields `y=z`), `=`-terminated runs, `String(authHeader)` coercion matching the old `exec` behavior, and keys bounded by the previous match position.

**Verification**
- `node --check lib/auth.js` — clean.
- `node tests/test-digest-auth.js` — 15/15 pass (the one test file covering this change; full suite left to the Verifier per the job).
- No regex remains on line 64 (now plain parsing), so the rule has nothing to flag; the remaining regexes in the file were never flagged.

**Left for the Surgeon**: the change is uncommitted on `lazarus/job-J09` (job says the Surgeon commits). The gate will need a fresh SonarCloud analysis to confirm the issue clears.