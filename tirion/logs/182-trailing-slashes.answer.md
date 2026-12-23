Done. All checks green.

**What changed**
- `src/handover/links.ts`: new exported `trimTrailingSlashes(url)` — walks back from the end with a `while` loop, no regex.
- Used it in the four flagged spots: `src/handover/card.ts` (buildChatCard and buildCardButtons `siteUrl`), `src/cli-report.ts` (`readEnvUrl`), `src/jira/sync.ts` (`patientRepoUrl`). Behaviour is unchanged — `readEnvUrl` still trims, strips, then maps empty to `undefined` (so a slashes-only env value still reads as unset), and the optional-chaining cases keep their `?? ""` semantics.
- `test/handover/links.test.ts`: four new cases covering all five required inputs (`"https://a.b"` stays; `"https://a.b/"` and `"https://a.b///"` → `"https://a.b"`; `""` stays; `"///"` → `""`).

**Verification** (all exit 0)
- `npx vitest run test/handover test/jira` — 310 passed
- `npm run build`
- Full suite with coverage — 52 files, **1,871 tests passed**, 97.93% lines overall
- `npx tsc --noEmit`

**Coverage of touched files**: `links.ts` 100% (all axes), `card.ts` 100% lines, `cli-report.ts` 98.14% lines, `jira/sync.ts` 99.61% lines.