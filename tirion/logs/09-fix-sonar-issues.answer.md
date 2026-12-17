Fixed all 11 issues:

- Alphabetical `localeCompare` sort.
- Five linear-time regex replacements.
- Fixed, non-inherited Git `PATH` with `process.execPath` fallback.
- Explicit initial values and arrow wrappers for both `reduce()` calls, covering four findings.

Validation passed:

- `npm run build`
- `npm test` — **153/153 tests**
- `npm run test:coverage` — every changed file has at least **82.55% line coverage**

No tests, suppressions, dependencies, or gate settings changed. Nothing remains unfixed locally; the next SonarQube analysis will confirm the gate. No commit was made.