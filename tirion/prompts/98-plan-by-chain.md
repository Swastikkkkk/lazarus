Second half of prompt 96. Change src/agents/planner.ts and test/agents/planner.test.ts only (a small dedupe in triage.ts is allowed, see point 5).

Prompt 97 made triage record per vulnerable package: severity, vulnerableRange, directParents, directParentsAreDev and (in buildVitals) patchedVersionExists. On the patient's real audit (the fixture test/fixtures/audit-v10.json is that audit's vulnerabilities map) parseAudit yields these critical and high details:
- uglify-js critical, fixAvailable false, directParents ["taper"]
- request critical and form-data critical, fixAvailable false, directParents ["coveralls"]
- babel-traverse critical, fixAvailable an object that is a downgrade of browserify-istanbul to 2.0.0, directParents ["browserify-istanbul"]
- shelljs high, fixAvailable { name: "standard", version: "17.1.2" }, directParents ["standard"]
and elliptic low with no published version outside its range. taper, coveralls, browserify-istanbul and standard are devDependencies.

1. Replace getSeverity (it uses the night-wide counts, so every package counts as critical): use each detail's own severity.
2. Replace allDirectParentsAreDev (always false) with the recorded directParentsAreDev.
3. Plan critical and high advisories by direct parent: group the details by their first direct parent, then for each group:
   a. If a detail has a fixAvailable object that is not a downgrade, plan the upgrade job to that target as today, covering every package in the group it clears.
   b. Else, if the parent is a devDependency and every detail in the group has fixAvailable false, plan one job: "Remove or replace the devDependency <parent>, which pulls in <packages> that have no safe upgrade", with these prompt lines: update every package.json script that names it (for example swap taper for tape, which the patient already uses); remove it if no script or test needs it; never touch runtime dependencies this way; the night's test command must still pass; install once. Done condition: npm audit reports no critical or high advisory for the listed packages.
   c. Else, if the only fix is a downgrade, plan the prompt-94 case b job (npm overrides moving the vulnerable transitive to a maintained version outside its range, or replace the parent if only a script the night's tests do not run uses it).
   d. Else (runtime parent, no patched version) add each package to noSafeFix with a plain reason.
4. Low or moderate packages with patchedVersionExists false go to noSafeFix ("every published version of elliptic is inside the advisory range") and get no job. Other low and moderate packages keep today's rules.
5. Dedupe directParents in triage (shelljs currently gets ["standard", "standard"]).
6. Test on the fixture: exactly four critical-or-high jobs (standard upgrade covering shelljs; remove-or-replace taper covering uglify-js; remove-or-replace coveralls covering request and form-data; overrides job for browserify-istanbul covering babel-traverse) and elliptic in noSafeFix when patchedVersionExists is false. Add unit tests for each branch. Keep planner.ts line coverage above 90% and the repo at or above 96%.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
