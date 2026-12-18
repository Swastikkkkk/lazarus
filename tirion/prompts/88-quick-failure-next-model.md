Twice tonight the Surgeon's first Tirion try ended without a change and cost a whole attempt. From the real night log:

  J01 (Upgrade karma): tirion.finished exitCode 1 after 37 s, timedOut false; job.rejected "Tirion exited with code 1". The retry (same model) finished in 212 s and merged.
  J03 (Upgrade karma-phantomjs-launcher): tirion.finished exitCode 1 after 1201 s (the whole 20 minute budget); the retry finished in 940 s and merged.

Since prompt 85 the Surgeon switches to the next model in LAZARUS_SURGEON_MODELS when a model goes silent. Extend that in src/agents/surgeon.ts (and its tests) only:

1. A quick failure counts like a stall: Tirion exits non-zero within LAZARUS_SURGEON_QUICK_FAIL_SECONDS (default 90) of starting, did not time out, and the worktree has no changes. Log surgeon.model_failed_fast { model, afterSeconds, exitCode } and rerun with the next model in a clean worktree inside the same attempt and remaining budget, exactly like the stall path. Do not add such a model to the remembered stalled list (a quick failure may be a one-off).
2. Read the end of the try's jsonl for the run_outcome reason (the existing readRunOutcomeReason helper) and put it in the job.rejected reason and in tirion.finished detail as reason, so the morning report says why Tirion stopped instead of only "exited with code 1". Keep it under 200 characters and strip anything that looks like a URL or key.
3. When a try ends by Tirion's own timeout (exit non-zero, near the full budget) and the worktree has changes, keep today's soft-exit behaviour. When it has no changes, record reason "Tirion ran out of time before changing anything" so the retry prompt can tell the model to make the version change first and research less.
4. The retry prompt for a job whose previous try ran out of time adds one line: "Last try ran out of time. Make the package.json change first, install once, then check."
5. Tests with mocks for each point, using the J01 and J03 examples as fixtures.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests. Line coverage stays at or above 96%.
