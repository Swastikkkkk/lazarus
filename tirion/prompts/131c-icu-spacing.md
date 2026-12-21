Fix the heartbeat path in src/nurse/monitor-svg.ts so shapes never draw backwards. Change src/nurse/monitor-svg.ts and test/nurse/monitor-svg.test.ts only. Start writing code right away.

1. Each shape spans from its left edge to its right edge (merged x-12 to x+18, no_safe_fix and needs_human x-6 to x+6). Move a shape right until its left edge is at least 6 units after the previous shape's right edge. Cap x so the right edge stays at or below 994.
2. Every x in the path must be greater than or equal to the x before it.
3. Tests: night 6's beats (offsets 0.05, 0.07, 0.07, 0.10, 0.10, 0.17, 0.17) give a path whose x values never decrease; two merged beats at the same offset are 36 units apart; a beat at offset 1 stays inside 1000.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
