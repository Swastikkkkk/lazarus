On the Dec 17 night, job J07 "Upgrade elliptic to clear its npm audit advisories" ended with no change after 15 minutes. elliptic is not in the patient's package.json; it comes in through browserify. The Surgeon prompt only says to change package.json to a version that clears it, so Tirion found nothing to edit. Give the Planner and the Surgeon what npm audit already knows. Touch only src/agents/triage.ts (parseAudit), src/agents/planner.ts and their tests.

1. parseAudit: for the npm 7+ "vulnerabilities" format, also return details per package: isDirect (boolean), via (names of the packages it comes through, from effects or the parent chain, at most 3) and fixAvailable (false, true, or { name, version, isSemVerMajor }). Keep packages and counts exactly as they are; details is an optional new field, so older code and checkpoints still work.
2. Planner security seeds: when details exist for the package, write a done condition and guidance that fit:
   - direct dependency: as today.
   - transitive with fixAvailable { name, version }: "Upgrade <name> to <version> in package.json, which clears <pkg>".
   - transitive with no usable fix: "Add an npm overrides entry in package.json that pins <pkg> to the lowest version that clears the advisories, then install".
   The done condition stays "npm audit reports no advisories for <pkg>".
3. CONCERN_GUIDANCE.security adds one sentence: if the package is not listed in package.json, upgrade its parent or add an npm overrides entry; never edit node_modules.
4. Do not add suppressions, exclusions or skipped tests, and do not change the policy rules.

Tests with fixed npm audit JSON only: a direct package, a transitive one with fixAvailable, a transitive one with fixAvailable false, and the old advisories format unchanged.

The whole suite must pass and coverage must not drop. No skipped tests. Keep it under 150 lines of change.
