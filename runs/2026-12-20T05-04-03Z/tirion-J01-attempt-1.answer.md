Done. The done condition is met.

## What I did
Added a scoped npm override in `package.json` under `overrides`:
```json
"browserify-istanbul": {
  "istanbul-lib-instrument": "^6.0.0"
}
```

**Why `^6.0.0`:** The job wants the newest major outside `<=1.10.2` that browserify-istanbul still loads. I verified (via `npm view` lookups + source inspection) that the `createInstrumenter` / `instrument(code, file, cb)` API browserify-istanbul relies on is unchanged up through the newest major, **6.0.3**, and confirmed end-to-end in a throwaway `/tmp` dir that browserify-istanbul actually instruments code with 6.x (`LOAD_OK`). I did **not** downgrade browserify-istanbul (stays `^3.0.1`).

## Verification
- `npm install` (LAZARUS_PATIENT_INSTALL_COMMAND was unset) → 766 packages, exit 0.
- browserify-istanbul loads; `istanbul-lib-instrument` resolves to **6.0.3** under it.
- `npm audit` (run once): **`istanbul-lib-instrument` — CLEAN**, **`babel-traverse` — CLEAN** (neither appears in the advisory set at all; 6.x uses scoped `@babel/*`, dropping the vulnerable unscoped `babel-traverse`).

## Notes
- **Not committed** — the request says the Surgeon commits; `package.json` is left modified on `lazarus/job-J01` (1 uncommitted path). `node_modules`/`package-lock.json` are gitignored.
- The audit still reports 37 vulnerabilities from **unrelated** packages (codecov→teeny-request, glob, uuid, eslint, core-js, etc.). Those are outside this job's scope (`This job covers: istanbul-lib-instrument, babel-traverse`), and the job says change only what it needs — so I left them untouched.