Done. Both files rewritten, everything passes.

**What changed** (only these two files):
- `src/handover/links.ts` — rewritten around one private helper, `splitLinks(text)`, which walks with `indexOf` and returns `{ kind: "text" }` / `{ kind: "link", label, url }` parts (a `[label](url)` is a link part only for http/https urls, so `[x](ftp://a.b)` stays text). The four exports:
  - `link(label, url: string | undefined)` — markdown link only for http(s) urls; `[`/`]` in the label become `(`/`)`; `)` and spaces in the url are encoded as `%29`/`%20`; empty/undefined/javascript/ftp urls yield just the label.
  - `toSlack` — `<url|label>` (url first), `& < >` escaped everywhere, `|`→`/` in labels, `**x**`→`*x*`; a `|` outside labels stays.
  - `toDiscord` — `[label](<url>)`, no escaping at all.
  - `toPlain` — `label: url`, bold markers dropped, no escaping.
  Only simple regexes are used (`/^https?:\/\//i`, `/\*\*([^*]+)\*\*/g`) — no nested or adjacent repeats; no commented-out thoughts.
- `test/handover/links.test.ts` — rewritten with 24 tests checking exactly the specified results, plus two-links/`[not a link]`/ftp-link/empty-string for all three converters and malformed-syntax cases.

One real bug was caught and fixed mid-run: `splitLinks` initially dropped the text preceding the first link candidate.

**Checks** (all pass):
- `npx vitest run test/handover/links.test.ts` — 24/24
- `npm run build` — clean
- `npm run test:coverage` — 52 files, **1,796 tests**, all pass; overall coverage 97.85% lines (threshold 80%)
- `npx tsc --noEmit` — clean

**Coverage of the touched file:** `src/handover/links.ts` — 100% statements, branches, functions, lines.

Assumptions: `link` accepts `http://` as well as `https://` (preserves the old scheme check; the spec lists no http rejection); no commit/push was made, per the run rules. Note: the vitest GitHub-Actions reporter hit an unrelated EROFS writing its summary to a read-only `_runner_file_commands` path on one invocation; all runs since passed without it.