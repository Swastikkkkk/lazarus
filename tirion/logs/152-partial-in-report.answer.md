All checks I could fit in the window pass. Final status:

## What changed (source, all in the allowed scope)

- **`src/nurse/chart.ts`** — `TreatmentEntry` carries an optional `partial` text; new exported `partialTextByJob` takes each job's **last** `job.partial` note and cuts it at the first list of names (`fixed 8 of 10 target tests; 2 still fail`); `buildMorningModel` wires it onto merged jobs. Fully fixed jobs get no `partial`.
- **`src/nurse/timeline.ts`** — `job.partial` renders explicitly as `partly fixed: <note>` (was an anonymous detail dump).
- **`src/nurse/markdown.ts`** — treatment line shows `J04 <title> (fixed 8 of 10 target tests; 2 still fail):`.
- **`src/nurse/html.ts`** — same on the HTML treatment title, through `escapeHtml`.
- **`src/handover/card.ts`** — merged bullets show `• J04 <title> (…)`; only the title is shortened, the job id and partial text are never the cut part. This is the `.txt` and the Discord post (both carry the card text).
- **`src/nurse/nurse-agent.ts`** — `NightJobFact` gains `partial`, filled from treatments in `read_night`; the system prompt now says a merged job with a partial text must be described as **partly fixed, naming both numbers** (tests fixed and still failing), never fully fixed.
- **`src/jira/sync.ts`** — `job.partial` adds the comment `Partly fixed: <note>` (140-char cut kept via the existing `cutComment`) to the ticket and mirrors the same cut comment to the linked GitHub issue on the shared issue chain; no status, label or assignee change, nothing to chat. **Not yet applied** — see below.

## Verified

- `npx tsc --noEmit` — clean.
- Existing tests for every touched area (`chart`, `timeline`, `report`, `html`, `card`, `sync`, `nurse-agent`) — **exit 0**, all pass unchanged, so output with no `job.partial` is unchanged. (A trailing EROFS in the output is vitest's GH-Actions reporter failing to write a step summary on the read-only runner path, after the run passed.)

## What remains (ran out of the time window)

1. **The `src/jira/sync.ts` `job.partial` case itself** — the design is settled (action with `agentLabel: AGENT_OMEGA`, comment `Partly fixed: <note>`, no status, plus a comment-only mirror to the issue via `issueWriteOnChain`, modeled on `mirrorMove`), but the edit did not land before the deadline. The other six files are complete and consistent without it.
2. **New tests** for the partial path in each output (chart cut/last-wins, timeline line, markdown/HTML line, card bullet incl. long-title cut, nurse facts + instructions, Jira/GitHub comments), the explicit "no `job.partial` → unchanged" cases, and the 140-char cut.
3. **`npm run build`, full `npm test`, `npm run test:coverage`** not yet run; the ≥97.4% lines / 88.4% branches floors are unmeasured.

No commit was made: the repo rules forbid committing from a Tirion run (the workflow commits). The one uncommitted path that predates this run (`tirion/logs/152-partial-in-report.answer.md`) is a workflow log, not mine, and was left untouched.