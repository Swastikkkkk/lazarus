All checks pass. Let me provide a summary:

## Summary

**Changes made:**

1. **`src/agents/verifier.ts`** - Modified `runCodegenPolicyCheck` to:
   - Accept an optional `targetBranch` parameter (passed from `options.targetBranch` by night.ts)
   - Use `git merge-base HEAD <targetBranch>` to find the true base commit for the job
   - Fall back to `HEAD~1` when `targetBranch` is missing or `merge-base` fails
   - Log `verifier.policy_base_fallback` with the reason when falling back
   - Use the computed `baseRef` for `git diff`, `git diff --name-status`, and `git ls-tree` commands

2. **`test/agents/verifier.test.ts`** - Added 5 new tests:
   - **J32 case**: Passes when retry reverts bad first commit and only safe changes (package.json version bump) remain against base
   - **Real eslint-disable**: Fails when net diff against base truly adds an `eslint-disable` line
   - **Real private key**: Fails when net diff against base truly adds a `-----BEGIN PRIVATE KEY-----` line
   - **Fallback on merge-base failure**: Falls back to `HEAD~1` and logs `verifier.policy_base_fallback`
   - **Fallback when targetBranch not provided**: Uses `HEAD~1` directly without calling `merge-base`

**Verification results:**
- ✅ All 890 tests pass
- ✅ Line coverage: 96.04% (above 96% threshold)
- ✅ `npx tsc --noEmit`: clean
- ✅ `npm run build`: clean