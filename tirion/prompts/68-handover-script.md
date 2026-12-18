New feature, part 1 of the morning handover: a short story script read by three hospital characters about what the night did, built only from facts in the morning chart. Later prompts add Omega agents, voices, a video, a Discord post and an email digest on top of this. Create src/handover/script.ts and test/handover/script.test.ts. Do not change existing files. Under 300 lines of source.

1. Types:
   - `Speaker = "triage" | "surgeon" | "nurse"`. Display names: triage "Dr. Triage", surgeon "Dr. Scalpel", nurse "Nurse Night".
   - `HandoverFacts`: patientName, hoursOnShift (number or null), merged (array of { jobId, title, commitSha, commitLink }), rejected (array of { jobId, text }), needsHuman (array of strings), vitals (array of { label, before, after, arrow }), restarts (number).
   - `HandoverLine`: { speaker, text } where text is at most 160 characters.
   - `HandoverCard`: { kind: "vitals" | "merged" | "failed" | "attention" | "title", title: string, rows: string[] } with at most 5 rows of at most 60 characters each. Cards are the on-screen text of a scene.
   - `HandoverScene`: { id: string, card: HandoverCard, lines: HandoverLine[] } with 1 to 3 lines.
   - `HandoverScript`: { patientName, headline (at most 100 characters), scenes: HandoverScene[] (3 to 7 scenes), source: "agent" | "fallback" }.
2. `factsFromMorningModel(model: MorningModel): HandoverFacts` reading src/nurse/chart.ts's MorningModel: merged from treatments, rejected from complications of kind "rejected fix", needsHuman from model.doctor, vitals from vitalsRows.
3. `buildFallbackScript(facts: HandoverFacts, headline?: string): HandoverScript`, deterministic, in this order:
   - "title" scene: nurse opens the handover for the patient and the hours on shift.
   - "vitals" scene: triage reads the vitals that changed, before and after (at most 5 rows).
   - "merged" scene: surgeon names how many fixes were merged and the first few by title (at most 5 rows of job id and short title).
   - "failed" scene, only when something was rejected or a restart happened: surgeon says plainly what did not work. Honest, no spin.
   - "attention" scene: nurse says what needs a human in the morning, or that nothing does.
   Lines are short spoken sentences, plain words, no em dashes, no emojis. A light dry hospital joke is allowed in the title scene only.
4. `checkScriptHonesty(script: HandoverScript, facts: HandoverFacts): string[]` returns problems: any number written in a line or card row that does not appear in the facts (counts of merged, rejected, needsHuman and restarts, hoursOnShift, vitals before and after values, and digits inside job ids and titles count as facts); any job id that is not in the facts; any limit above broken. An empty array means honest.
5. `validateScriptShape(value: unknown): { ok: true, script: HandoverScript } | { ok: false, reason: string }` for parsing a model's JSON later.

Tests: facts mapping from a small MorningModel fixture; fallback script on a night with merges only, one with rejections and a restart, and an empty night; honesty check catches an invented number and an unknown job id and passes the fallback; shape validation rejects each broken limit. Run the new test file, then npm run build, npm test and npm run test:coverage. Everything must pass, no skipped tests.
