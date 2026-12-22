Done. All checks pass; the uncovered lines listed above are all pre-existing branches (`job.already_done` case, non-`Error` warn fallback, env/fetch defaults, marker-match fallbacks) — every new branch has a test. No commit is made, per the standing rule that the workflow commits.

**What changed**

- `src/jira/sync.ts`
  - `moveAndRelabel` now compares the wanted status to the ticket's status ignoring case; a repeat skips `transitionTo` entirely (no wasted call, no false "no such status" warning or comment) but still relabels, reassigns and comments. Real moves — including a move back like Gate → In Progress — transition, post to chat and mirror exactly as before.
  - GitHub issue `comment`, `close` and `label` mirror writes now run on the same shared chain that opens issues (`issueWriteOnChain`), so no two issue writes run at the same moment; failures still only warn and never stop the chain.
- `src/jira/issues.ts`
  - New `ensureLabel`: before the first `openIssue`/`label` call that needs a label, it `POST`s `/repos/{repo}/labels` with name and color, treats 422 as "already exists", remembers one promise per label name so concurrent calls share one request, forgets failed requests so the next call retries, and any other failure only means the label could not be prepared — the issue call itself proceeds.

**Tests** — 111 jira tests pass (was 103; +8 new: repeat skips transition but relabels/reassigns/comments, different-case status counts as same, move back is real, two jobs moving never overlap issue writes, two concurrent opens share one label request, 422 is fine, 500 on the label still opens the issue and retries next call, label asked once across later calls). Existing assertions changed only where the request says: skipped transitions and the extra label request. No skipped tests; no token in any error/warning.

**Verification** — `npm run build`, `npm test`, `npm run test:coverage` and `npx tsc --noEmit` all exit 0. Coverage of touched files: `issues.ts` 100% lines, `sync.ts` 99.14% lines; overall 97.41% lines / 88.55% branches — above the required 97.4% / 88.4%, with zero threshold failures.