After the 6-hour run the patient (request) still has 7 critical and 6 high npm audit warnings, and the planner did not plan a job that could clear them. Measured on the patient's master today:

- taper (direct devDependency) -> tap 0.1.4 -> runforcover -> bunker -> burrito -> uglify-js 1.1.1: critical and high, fixAvailable false. taper's latest still pulls tap 0.1.x. The patient's test-cov script already runs tape directly; only the test-ci script uses taper.
- coveralls (direct devDependency) -> request 2.88.2 -> form-data 2.3.3: critical, fixAvailable false. coveralls' latest still depends on the deprecated request; the night's test command does not use coveralls.
- browserify-istanbul (direct devDependency) -> istanbul-lib-instrument 1.10.2 -> babel-traverse, babel-template: critical. npm audit's only fix is a downgrade to 2.0.0 (an older major), which the planner correctly refuses, so no job was planned at all.
- standard 9 -> eslint 3 -> shelljs 0.7.8: high, fixed by standard 17.1.2 (planned, failed for other reasons fixed in prompt 93).
- elliptic: low, every published version is inside the advisory range, so no version can clear it. J10 spent two tries on it.

Change src/agents/triage.ts, src/agents/planner.ts, the Nurse report and their tests so a night plans a real fix for every critical and high warning that has one, and says plainly which have none:

1. Triage: for each vulnerable package, find the direct dependencies that pull it in by walking npm audit's `effects` (or `via`) graph up to entries with isDirect true. Record them on the audit detail as `directParents`.
2. Triage: for a package with fixAvailable false, check whether any published version is outside the advisory range: run `npm view <name> versions --json` (one lookup per package, through the existing command runner, with a timeout) and compare with the advisory range using a small built-in range check for the forms npm audit uses ("*", "<x", "<=x", ">=a <b", ">=a <=b", and "||" lists). Record `patchedVersionExists: true | false | "unknown"`.
3. Planner, for critical and high only (moderate and low keep today's rules):
   a. Fix by upgrade, as today.
   b. Only fix is a downgrade: plan "Clear the advisories reached through <direct parent> without downgrading it: add an npm overrides entry that moves <vulnerable transitive> to a maintained version outside the advisory range, or replace <direct parent> if only a script the night's tests do not run uses it". Done condition: npm audit reports no critical or high advisory for the listed packages.
   c. fixAvailable false, the package has a patched version: plan an overrides job pinning it to the lowest patched version.
   d. fixAvailable false, no patched version, reached only through a devDependency: plan "Remove or replace the devDependency <direct parent>, which pulls in <packages> that have no patched version", with prompt lines: update every package.json script that names it (for example swap taper for tape, which the patient already uses); remove it if no script or test needs it; never touch runtime dependencies this way; the night's test command must still pass. Done condition: npm audit reports no critical or high advisory for the listed packages.
   e. No patched version and reached through a runtime dependency, or patchedVersionExists false for a low or moderate advisory: plan no job. Add it to a new plan field `noSafeFix: [{ name, severity, reason }]` with a plain reason such as "every published version of elliptic is inside the advisory range".
4. Nurse: the morning report (markdown, html and the plain summary) gets a short "No safe fix" section listing noSafeFix entries with their reasons, so a person knows why they remain.
5. Tests with mocks for each case above, using the taper, coveralls, browserify-istanbul and elliptic examples as fixtures.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
