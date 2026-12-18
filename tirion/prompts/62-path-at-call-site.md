The SonarQube Cloud gate is still red: typescript:S4036 at src/agents/surgeon.ts line 244, the options object of the execFile("git", ...) call in runGitCommand. Sonar checks the PATH where the env is passed, and since prompt 59 the env comes from a call to gitCommandEnv, so it cannot see that PATH is fixed. Before prompt 59 the env literal with PATH was written right in runGitCommand and the gate was green. Fix it in the code, not with suppressions, exclusions or NOSONAR. Touch only src/agents/surgeon.ts and test/agents/surgeon.test.ts. Under 20 lines changed.

1. In runGitCommand, build the env as an object literal that ends with PATH written out: `const env: NodeJS.ProcessEnv = { ...gitCommandEnv(process.env.HOME), PATH: "/usr/bin:/bin" };`. Keep gitCommandEnv exported and unchanged in what it returns, so its tests keep passing.
2. Nothing else changes: same timeout, killSignal, shell false and non-interactive variables.

Run test/agents/surgeon.test.ts first, then the whole suite and npx tsc --noEmit. Everything must pass, no skipped tests.
