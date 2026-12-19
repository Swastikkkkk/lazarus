Done. Job J10 complete:

- **Change**: `lib/helpers.js` lines 53–55 — replaced the three `parseInt(...)` calls in `version()` with `Number.parseInt(...)` (radix `10` kept). This was the only `parseInt` usage in the file (grep-confirmed), so all three S7773 findings are addressed.
- **Verification**:
  - `node --check lib/helpers.js` — syntax ok; `version()` returns `{ major: 22, minor: 24, patch: 0 }`.
  - Covering test `tests/test-agent.js` (exercises `version()` via the `forever` tests): **20/20 pass**.
  - `npx standard lib/helpers.js` — exit 0; the reported `no-var` warnings are pre-existing and untouched by this change.
- **Notes**: installed `node_modules` (gitignored, per repo profile) so the covering test could run; nothing committed — the diff on `lazarus/job-J10` is left for the Surgeon. No other files changed.