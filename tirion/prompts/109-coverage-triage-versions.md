Raise test coverage, tests only, for the version logic that decides whether an audit finding has a safe fix. Repo line coverage is 95.0% and must reach 96%. Another prompt covers night.ts and surgeon.ts at the same time, so do not touch their tests.

1. src/agents/triage.ts, currently 88.4% lines. These exported functions are not tested at all: compareVersions (line 516), versionSatisfiesRange (536) and checkPatchedVersionExists (571); findDirectParents (450) and the effects walk around line 430 are partly untested. Uncovered lines: 288, 314-315, 337, 358, 362, 436, 451-476, 517-562, 579-592, 624, 770, 1199. Test each function directly: equal, lower and higher versions, prerelease and "v" prefixes, missing parts; every operator (<, <=, >, >=, =, *), two-part ranges and "||" alternatives; checkPatchedVersionExists with a mocked runner returning a version list that has a patched version, one that does not, a non-zero exit, and output that is not JSON (expect true, false, "unknown", "unknown"); findDirectParents with direct, transitive, circular and missing entries.
2. src/handover/discord.ts, 88.9%: lines 46-65, the embed trimming when the total passes 6000 characters (long title, long description, many long fields, a field cut to the remaining room, the loop stopping at 6000).
3. src/nurse/html.ts, 91.8%: lines 142, 209-222.

Change only test/agents/triage.test.ts, test/handover/discord.test.ts and the html test file. Do not change src/ unless a test exposes a real bug; then fix only that bug and name it in your summary. Mocks only. Each test asserts behaviour. No skipped tests.

Run the new tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass.
