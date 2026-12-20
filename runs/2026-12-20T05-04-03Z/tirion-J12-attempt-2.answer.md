Done. Fixed `javascript:S2871` in `lib/oauth.js`:

- **Change**: replaced the argument-less `.sort()` in `OAuth.prototype.concatParams` (line 82) with an explicit UTF-16 code-unit comparator:
  ```js
  }).sort(function (a, b) {
    return a < b ? -1 : a > b ? 1 : 0
  })
  ```
  This preserves the exact default sort order (strings compared by code units), so behavior is identical for any input. No `localeCompare`, no suppression comments, no hash/signature algorithm touched.

- **Verified**: `node --check lib/oauth.js` passes; `npx mocha tests/test-oauth.js` passes all 45 tests (the one test file covering this code). No tests were modified.

Change is left uncommitted on `lazarus/job-J12` for the Verifier/Surgeon.