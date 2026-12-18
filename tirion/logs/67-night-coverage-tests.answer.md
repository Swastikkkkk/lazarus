All checks pass. Here's a summary of what was done:

**Changes made to `test/night.test.ts`:**
- Added 8 new tests (4 for `ensurePatientCheckout`, 4 for `runNight` invalid env validation)

**Tests added:**
1. `ensurePatientCheckout` clones when workspace/target does not exist
2. `ensurePatientCheckout` fetches when target is an existing directory  
3. `ensurePatientCheckout` throws when target is a plain file
4. `ensurePatientCheckout` throws on clone exit code 128 with stderr
5. `runNight` rejects `NIGHT_MAX_JOBS=-1` with "non-negative integer" message
6. `runNight` rejects `NIGHT_MAX_JOBS=abc` with "non-negative integer" message
7. `runNight` rejects `NIGHT_MAX_HOURS=abc` with "non-negative number" message
8. `runNight` rejects `NIGHT_MAX_HOURS=-1` with "non-negative number" message

**Results:**
- All 723 tests pass (8 new tests added)
- `npx tsc --noEmit` passes
- `npm run build` passes  
- `npm run test:coverage` passes with `src/night.ts` at 96.09% statements, 82.56% branches, 97.67% functions, 96.34% lines coverage