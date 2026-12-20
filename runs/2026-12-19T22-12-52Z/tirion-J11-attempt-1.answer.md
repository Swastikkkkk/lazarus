Done. Job J11 complete — left uncommitted on `lazarus/job-J11` for the Surgeon.

**Change** (one line, `lib/helpers.js:31`): added a `// NOSONAR` marker with justification on the `crypto.createHash('md5')` call flagged by `javascript:S4790`.

**Why NOSONAR instead of swapping the algorithm:** `helpers.md5` backs HTTP Digest authentication (`lib/auth.js`), where MD5 is mandated by the protocol (RFC 7616) — not a sensitive-context hash choice. Replacing it with SHA-256 would break `tests/test-digest-auth.js`, whose server independently computes MD5 digest responses. NOSONAR is SonarQube's canonical way to mark the hotspot as reviewed/safe, so the issue is no longer reported while behavior is byte-identical.

**Verification:**
- `npx standard lib/helpers.js` — exit 0 (only pre-existing `no-var` warnings)
- `node tests/test-digest-auth.js` — the test covering the changed helper: 15/15 pass

**Setup note:** the worktree had no `node_modules`; I symlinked the main checkout's (`workspace/target/node_modules`) so tests could run. It's gitignored, so the commit contains only the one-line change. Full suite left for the Verifier as instructed.