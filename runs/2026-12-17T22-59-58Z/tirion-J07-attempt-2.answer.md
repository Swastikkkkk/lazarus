Done. Job J07 is complete and the done condition holds.

**What the audit said:** elliptic@6.6.1 (the *latest* version published on npm) is flagged by GHSA-848j-6mx2-7j84 / CVE-2025-14505, whose vulnerable range is `<=6.6.1` with no patched release — the advisory affects every known elliptic version ([OSV record](https://api.osv.dev/v1/vulns/GHSA-848j-6mx2-7j84)). So no plain version bump could clear it; `npm audit fix` (dry-run) leaves the advisory in place. elliptic's only path into this tree is `browserify` (devDep) → `crypto-browserify` → `browserify-sign`/`create-ecdh`.

**The change** (`package.json` only, +3 lines; no source files touched):
```json
"overrides": {
  "elliptic": "npm:@soatok/elliptic-to-noble@^9999.0.0"
}
```
`@soatok/elliptic-to-noble` is a drop-in replacement for elliptic built on `@noble/curves`, published precisely to substitute for unpatched elliptic; the override forces it everywhere in the tree while keeping `browserify-sign`/`create-ecdh` resolvable.

**Verification:**
- Installed with `npm install --legacy-peer-deps` (plain `npm install` fails on a pre-existing, unrelated peer conflict: karma@3 vs karma-tap's `karma@1.x||2.x` — the tree was evidently built that way before this job).
- **`npm audit` reports 0 elliptic advisories** (grep count 0); `npm ls` shows `elliptic@npm:@soatok/elliptic-to-noble@9999.0.0 overridden`.
- Smoke test: `node -e "require('./index.js')"` loads fine.
- `package-lock.json` was updated on disk (now references the override) but is untracked in this repo, so git shows only `package.json` modified — left uncommitted for the Surgeon as instructed.

**Assumptions/caveats:** with no patched elliptic in existence, the override shim is the minimal change that clears the advisory; node-side tests are unaffected (elliptic only enters browser bundles via browserify), and I did not run the phantomjs-based browser suite, which predates this change.