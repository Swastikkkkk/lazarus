Prompt 46 added preCheckJob in src/night.ts (around line 303) but no tests, and it calls the real runCommand, so tests cannot fake it. Touch only src/night.ts and test/night.test.ts. Keep it small: under 150 lines.

1. In src/night.ts, add `commandRunner?: CommandRunner` to NightOptions (import the type CommandRunner from ./agents/triage.js). Put the resolved runner on NightContext, defaulting to runCommand. In preCheckJob use it for the install call (line ~316) and for `runner:` in doneConditionContext (line ~332). Change nothing else.
2. In test/night.test.ts, add one describe block "already-done pre-check". Reuse the existing helpers execute(), fakeSteps(), plan(), events(). Build a job with doneCondition "npm audit reports no advisories for elliptic". The fake commandRunner is vi.fn(async (file, args) => ...): for "npm" with args[0] "audit" return { exitCode: 1, stdout: <audit JSON>, stderr: "" }; for anything else return { exitCode: 0, stdout: "", stderr: "" }. Audit JSON with no elliptic: {"vulnerabilities":{}}. Audit JSON with elliptic: {"vulnerabilities":{"elliptic":{"name":"elliptic","severity":"high","isDirect":false,"via":[],"fixAvailable":true}}}. Four tests:
   - audit JSON without elliptic: steps.surgeon is not called, events include job.already_done for that job, and the result summary counts 1 in jobsAlreadyDone.
   - audit JSON with elliptic: steps.surgeon is called.
   - the install call (first call, not "audit") returns exitCode 1: events include job.precheck.install_failed and steps.surgeon is called.
   - the job from jobs(1) (doneCondition "npm run build exits 0"): the commandRunner is never called.

Run npx vitest run test/night.test.ts first, then the whole suite. Everything must pass, with no skipped tests.
