Morning handover, email digest. A short, accessible email that says what the night fixed, what failed and what needs a human, with a link to every change. Create src/handover/digest.ts and test/handover/digest.test.ts only. Do not change existing files. Under 220 lines of source. No new dependencies.

1. `buildDigest(model: MorningModel, options: { reportUrl?: string; videoUrl?: string; repoUrl?: string } = {}): { subject: string; text: string; html: string }` using src/nurse/chart.ts's MorningModel.
   - subject: "Lazarus morning report: N fixed, M need you" (N merged treatments, M doctor items plus rejected fixes; say "nothing needs you" when M is 0). At most 90 characters.
   - text (plain text email, the accessible version): a 3 to 5 line summary first (hours on shift, fixes merged, what failed, what needs a human), then a "Fixed" list with one line per merged job: job id, title, short sha and the commit link; then "Did not work" with each rejected fix or crash, said plainly; then "Needs you"; then the vitals that changed as "label: before -> after"; then the report and video links when given. Plain words, no em dashes, no emojis.
   - html: the same content as semantic HTML (h1, h2, ul, a, a simple table for vitals with th scope), inline styles only, dark text on white, at least 16px body text, every link has readable text (never a bare "here"), lang="en", and no images. Escape every value taken from the model.
2. Every link comes from the model (commitLink, gateLink, proof URLs) or from the options. Never invent a URL. Skip a link that is null.
3. Keep it honest: if nothing merged, the summary says so first.

Tests: a night with merges, a rejected fix and a needs-human item; an empty night; HTML escaping of a title with < and &; subject length limit; no link appears that is not in the input. Run the new test file, then npm run build, npm test and npm run test:coverage. Everything must pass, no skipped tests.
