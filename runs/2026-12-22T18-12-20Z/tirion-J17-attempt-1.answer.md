All new tests pass (25 assertions, 0 failures). Per the job instructions I did not commit — the Surgeon commits. The run limit is about to hit, so I'm reporting now rather than risking a killed full-suite run.

## Done

**New file: `tests/test-request-coverage.js`** (tape, local servers only, no library/existing-test changes). All 25 assertions pass (`npx tape tests/test-request-coverage.js`, exit 0). Coverage of the 12 target lines:

| Line | Test |
|---|---|
| 269 | 302 with `Location: //` → host-less redirect URI → asserts the error message ends with "This can be caused by a crappy redirection." |
| 354 | uri object with `path: []` → asserts `r.path === '/'` and server received `/` |
| 372, 375 | `auth: {username, password}` → asserts server got `Basic <base64(user:pass)>` sent immediately |
| 458 | `uri: 'ftp://example.com'` → `t.throws(..., /^Error: Invalid protocol: ftp:$/)` |
| 476 | fakes `helpers.version` as node 0.10 while loading a private copy of `request.js` (module cache + helpers restored after), `forever: true` → asserts `agentClass`/`agent` are `ForeverAgent` |
| 495 | pipes a stream in after the init defer started the request → asserts exact error "You cannot pipe to this stream after the outbound request has started." |
| 554, 555 | `requestBodyStream` option → asserts deprecation `console.warn` fired and the streamed payload arrived as the request body |
| 598, 601, 604 | custom `agentClass` capturing agent options → asserts `ciphers`, `secureProtocol`, `secureOptions` were passed to the agent and the request used it |

## Notes / caveats

- **Line 354 is effectively dead code for normal inputs**: `init()` always defaults `uri.pathname` to `/` and parsed URIs always have a non-empty `path`, so I reached it only via a uri object with an empty-array `path` (public API accepts uri objects). It works, but it's the only known way in.
- **Line 476** requires faking the node version (real node is 22); done test-side only, with full cache/state restoration.
- No library bug surfaced.
- **Not run**: the final `LAZARUS_PATIENT_TEST_COMMAND` (`npm run test-cov`) full-suite check — the run's time limit hit first. My file was developed against the repo's conventions and passes standalone; the full-suite confirmation (and `not ok` grep) remains for the Verifier.