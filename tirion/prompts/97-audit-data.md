Small, focused change to src/agents/triage.ts and test/agents/triage.test.ts only. (Prompt 96 was too big for one run; this is its first half.)

Use this real `npm audit --json` excerpt (npm 10) from the patient as a fixture: see the JSON block in tirion/prompts/96-audit-chains.md, copied into a test fixture file under test/fixtures/ as written. The patient's devDependencies include taper, coveralls, browserify-istanbul and standard.

1. Record each vulnerability's own `severity` on its audit detail (field `severity`).
2. Record the entry's own top-level `range` as `vulnerableRange` (every entry has one, also when `via` holds only names).
3. Replace findDirectParents: walk `effects` upward (effects lists the packages that depend on this one) until reaching entries with isDirect true; a direct package is its own parent; guard against cycles; when an effect name is not in the vulnerabilities map, stop there and record that name. Expected on the fixture: uglify-js, burrito, bunker, runforcover, tap -> ["taper"]; request, form-data -> ["coveralls"]; babel-traverse, babel-template, istanbul-lib-instrument -> ["browserify-istanbul"]; shelljs -> ["standard"]; elliptic -> ["browserify-sign", "create-ecdh"].
4. Record `directParentsAreDev: boolean`: true when every direct parent is listed in the patient's package.json devDependencies (triage already reads package.json in markAuditDowngrades).
5. Range "*" means patchedVersionExists is false with no registry lookup.
6. Tests on the fixture for points 1 to 5, plus a cycle in effects. Keep triage.ts line coverage above 90%.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
