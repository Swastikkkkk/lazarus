Done condition holds: a grep over the full `npm audit` output finds zero mentions of `@tootallnate/once` or `http-proxy-agent` (exit 1 = no matches). Job J01 is complete.

**What was done**
- **Root cause**: `@tootallnate/once@1.1.2` (GHSA-vpq2-c234-7xj6, fixed in ≥2.0.1) was transitive: `codecov@3.8.2` pins `teeny-request@7.0.1` exactly → `http-proxy-agent@4.0.1` → `@tootallnate/once@1`. Bumping codecov doesn't clear it (3.8.3 still pins teeny-request 7.1.1, still on http-proxy-agent 4), so the fix targets the middle link.
- **Change (only file touched: `package.json`, +3 lines)**: added `"overrides": { "teeny-request": "7.2.0" }` — 7.2.0 is the release that moved to `http-proxy-agent@^5`, which depends on `@tootallnate/once@2`.
- **Install**: `LAZARUS_PATIENT_INSTALL_COMMAND` was unset, so `npm install` was used, with `--legacy-peer-deps` because a pre-existing conflict (`karma-tap@3` peer-wants karma 1.x/2.x vs root karma@^3) blocks modern npm otherwise — that conflict exists independent of this change.
- **Verification**: resolved tree is now `teeny-request 7.2.0 → http-proxy-agent 5.0.0 → @tootallnate/once 2.0.1`; `npm audit` reports no advisory for `@tootallnate/once`.

**Notes / remaining**
- `package-lock.json` is gitignored in this repo, so the durable fix is the `overrides` entry, which holds on fresh installs (confirmed: lock was regenerated from scratch with it).
- No source files touched, no tests broken by install. Per the job, I did not commit — `package.json` is left uncommitted on `lazarus/job-J01` for the Surgeon/Verifier.
- The audit still lists 70 advisories for *other* packages (ajv, braces/karma chain, uuid, ws, xmlhttprequest-ssl, uglify-js…), several requiring breaking upgrades (e.g. karma@6) — out of scope for this job.