Logger listeners. Change src/log/jsonl-logger.ts and its test only. Start writing code right away.

1. JsonlLogger gets addListener(fn: (event: LogEvent) => unknown). After an event is written, each listener is called with it; a listener's thrown error or rejected promise is caught and never breaks logging.
2. flushListeners(): Promise<void> waits for every promise a listener returned so far.
3. Tests: a listener sees each event after it is in the file; a throwing listener and a rejecting listener do not stop logging; flushListeners waits for a slow listener.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
