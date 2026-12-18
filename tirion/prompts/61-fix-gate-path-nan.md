The SonarQube Cloud quality gate on Lazarus main went red after prompt 59: new_security_rating is B because of one new vulnerability, plus one new minor smell. Fix both in the code, not with suppressions, exclusions or NOSONAR comments. Touch only src/agents/surgeon.ts, src/agents/triage.ts and their tests. Under 30 lines changed.

1. typescript:S4036 at src/agents/surgeon.ts in gitCommandEnv: "Make sure the PATH variable only contains fixed, unwriteable directories." Set PATH to exactly "/usr/bin:/bin" (drop /usr/local/bin, which can be writable). git lives in /usr/bin on the Ubuntu runners Lazarus uses. Update the gitCommandEnv test to expect "/usr/bin:/bin". Do not build the PATH from an array or any other trick to hide the literal; the fixed safe value is the fix.
2. typescript:S7773 at src/agents/triage.ts firstNumber: return Number.NaN instead of NaN.

Nothing else changes. Run test/agents/surgeon.test.ts and test/agents/triage.test.ts first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests.
