All checks pass:
- **955 tests pass** (no failures, no skipped tests)
- **TypeScript compilation clean** (`npx tsc --noEmit` exits 0)
- **Coverage maintained** — `src/agents/planner.ts` at 99.26% lines / 91.38% branches (exceeds the 90% threshold)

**Changes made** to `test/agents/planner.test.ts`:
1. Renamed test `"low/moderate with downgrade fixAvailable object creates 'do not downgrade' job"` → `"low/moderate with downgrade fixAvailable object adds to skippedNoSafeFix"` — now asserts no security job, one `skippedNoSafeFix` entry with `{ name: "pkg-a", severity: "moderate", reason: "only fix npm offers is an older major" }`

2. Renamed test `"noParentPackages: low/moderate with downgrade fix creates 'do not downgrade' job"` → `"noParentPackages: low/moderate with downgrade fix adds to skippedNoSafeFix"` — same new assertions

Both tests now match the planner's updated behavior (prompt 104): low/moderate findings whose only fix is a downgrade produce no job and go to `skippedNoSafeFix` with the correct reason.