Prompt 66 was too big and timed out. This is its night.ts half, kept small. Raise coverage of src/night.ts with tests only. Touch only test/night.test.ts. Do not change any file under src/. Do not skip, disable or loosen any existing test. No network and no real git remote: use the injected git runner, steps, checkpoints and temp directories the suite already uses. Aim for about 6 short tests.

1. ensurePatientCheckout with a fake git runner and a temp workspace: when workspace/target does not exist it calls git clone with the configured URL; when target is a directory it calls git fetch origin <branch>; when target is a plain file it throws "Patient checkout is not a directory"; a clone that exits 128 throws "git clone failed with code 128: <stderr>".
2. runNight with NIGHT_MAX_JOBS="-1" rejects with "NIGHT_MAX_JOBS must be a non-negative integer", and with NIGHT_MAX_HOURS="abc" rejects with "NIGHT_MAX_HOURS must be a non-negative number". Use whatever env option runNight already takes.

Run test/night.test.ts first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests.
