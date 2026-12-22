Done condition is met and the in-scope fix is verified. Here's where things stand.

## What I did

**Dependency (the job itself):** `tape` is updated to `^5.11.0` (already in `package.json`, installed). `npm outdated` no longer lists tape — only `uuid`, which a prior job pins via `overrides`. **Done condition satisfied.**

**Fixed the tape‑5–caused test breakage** in `tests/test-oauth.js` (5 assertions, the `transport_method` tests). Root cause: tape 5's `t.deepEqual` calls `deepEqual(a, b, { strict: true })` from **deep‑equal 2.x**, whereas tape 4 used deep‑equal 1.x. Strict mode rejects a **null‑prototype** object against a plain object, and `querystring.parse` returns null‑prototype objects — so `t.deepEqual(qs.parse(...), {...})` failed even though contents matched. I normalized the actual with `Object.assign({}, qs.parse(...))`, preserving the assertion's intent. Verified: `tests/test-oauth.js` now passes **45/45**.

Change set is exactly one file: `tests/test-oauth.js` (+5/−5). Left uncommitted per "do not commit; the Surgeon commits."

## What remains / what still fails

The **`test-tunnel.js` / other SSL failures are not caused by the tape update.** They fail with `CERT_HAS_EXPIRED` because the TLS fixtures are expired: `tests/ssl/ca/ca.crt` (expired Feb 2022), `tests/ssl/test.crt` and `client.crt` (expired 2021). This is a stale‑fixture/environment issue independent of tape.

I deliberately did **not** regenerate the certs, because:
- The task scopes changes to the dependency "unless a test fails because of the new version" — these don't.
- The repo's `gen-all-certs.sh` only re-signs server/client/localhost leaves; it does **not** regenerate the expired CA, so it wouldn't fully fix the chain, and a half‑regen risks leaving fixtures broken.
- With the remaining minutes, a CA + full‑chain + `test.crt` regeneration couldn't be safely verified.

## Caveat / assumption

The retry cites "40 new failures," of which the oauth group is the version‑caused subset I fixed and verified. I could not run the whole suite (per instructions), so if any of the remaining failures are strict‑deepEqual issues in *other* files rather than the cert failures, they'd need a follow‑up — but a grep for the null‑prototype source (`qs.parse`/`querystring.parse`) shows `test-oauth.js` was the only assertion site, so the cert failures are the expected remaining set. If the Verifier's gate requires those SSL tests green, the correct follow‑up is regenerating the expired CA and leaf certs (out of scope for a dependency bump).