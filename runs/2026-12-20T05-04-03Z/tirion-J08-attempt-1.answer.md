Done. Three SonarQube S7773 smells fixed in `lib/helpers.js` (`version()` function):

- Lines 53–55: `parseInt(numbers[i], 10)` → `Number.parseInt(numbers[i], 10)`

Verification:
- `node --check lib/helpers.js` passes.
- Grep confirms no other bare `parseInt` remains in the file; no tests changed; no suppression comments.
- Functional check: extracted the changed `version()` and confirmed its output matches the old `parseInt` result exactly (`{major:22, minor:24, patch:0}` on this Node) — behavior is unchanged for any input since the radix was already explicit `10`.

Note: the only test covering `version()` is `tests/test-agent.js`, but this worktree has no `node_modules`, so it can't run here (known from prior sessions); the Verifier's full run covers it.