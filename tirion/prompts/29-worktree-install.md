The Verifier runs the patient's tests in a fresh git worktree, but nothing installs the patient's dependencies there, so the tests cannot find their runners. Triage also uses plain npm ci or npm install, which fails on request with ERESOLVE (karma 3 against karma-tap's karma 1 or 2 peer range).

1. Add LAZARUS_PATIENT_INSTALL_COMMAND, a shell-free command line split on spaces, for example "npm install --legacy-peer-deps --no-audit --no-fund". When unset, keep today's behavior: npm ci with a lockfile, npm install without.
2. Triage's install step uses that command in the patient checkout.
3. The Verifier runs the same install command in the job's worktree after the codegen policy check and before the build and tests. Record install { command, exitCode, ok } in the verification result and its checkpoint. A failed install rejects the job with the reason "dependencies did not install: <command> exited with code N". A resumed night reuses the checkpointed install result.
4. The gate is unchanged.

Tests with fakes only: the custom command reaches Triage and the Verifier; unset keeps npm ci or npm install; a failed worktree install rejects with that reason; install runs before tests; a resumed verifier step does not reinstall.

Keep it under 250 lines. Touch only verifier.ts, triage.ts, their tests and one README line.
