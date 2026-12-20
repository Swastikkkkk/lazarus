Both checks now have standalone verdicts, and the earlier conclusion stands:

- **`node --check lib/multipart.js`** — exit 0, no output (syntax OK).
- **`standard lib/multipart.js`** — the project's pinned linter, **standard 9.0.2** from the installed deps — exit 0 with **zero findings**. The earlier ambiguous run had resolved a different, newer `standard` via `npx` (source of the `no-var` warnings); the project's own version passes cleanly on the changed file. The stderr `shelljs` circular-dependency warnings are known noise from this old dep stack under Node 22, not lint output.
- The first standalone lint attempt failed only because the sandbox refused standard's cache write to `~/.standard-cache` (a known environmental issue recorded in workspace memory, which recommends a writable-HOME workaround); granting the exact cache file for that one command reproduced the same authoritative exit-0 result.

Job J12 remains complete: the S8786 regex at `lib/multipart.js:59` is replaced with a non-backtracking match, `tests/test-multipart.js` passes 172/172, lint and syntax checks pass on their own, and the change is left uncommitted on `lazarus/job-J12` for the Surgeon.