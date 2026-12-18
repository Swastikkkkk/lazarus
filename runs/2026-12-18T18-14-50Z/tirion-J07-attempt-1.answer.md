Done. Job J07 complete — done condition holds.

**Change** (only tracked file: `package.json`):
```json
"overrides": {
  "@tootallnate/once": "2.0.1",
  "ajv": "6.15.0",          ← added
  ...
}
```

**Diagnosis:** root `ajv` already resolved clean at 6.15.0 via `har-validator`; the flagged instance was the nested `node_modules/table/node_modules/ajv@4.11.8`, violating GHSA-v88g-cgmw-v5xw (`<6.12.3`, prototype pollution) and GHSA-2g4f-4pwh-qvx6 (`<6.14.0`, `$data` ReDoS).

**Version pick:** one `npm view` lookup (1 of 3 allowed). 6.x line runs …6.12.6 → 6.14.0 → 6.15.0; per the job's rule ("newest in the current major that clears"), pinned **6.15.0**, which clears both advisories. (The title's "lowest that clears" would be 6.14.0 — both satisfy the done condition; I followed the explicit body rule.)

**Install & verification:**
- `LAZARUS_PATIENT_INSTALL_COMMAND` unset → used `npm install --legacy-peer-deps`; the flag is this repo's established convention (workspace memory + ERESOLVE from karma-tap's `karma@1.x||2.x` peer observed twice this session). One real install total, within budget.
- Final `npm audit`: **no ajv advisories** (41 other advisories remain — out of scope). Lockfile and disk both show a single hoisted `ajv@6.15.0`; table's nested 4.x copy is gone.

**Not done (intentionally):** no source files touched, no test files run — the change is a dependency pin whose covering check is the audit; the full suite is left for the Verifier. Work left uncommitted on `lazarus/job-J07` for the Surgeon (`package-lock.json`/`node_modules` are gitignored and uncommitted).