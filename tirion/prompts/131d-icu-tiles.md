Lay out the vitals tiles in the HTML report so each part sits on its own line. Change src/nurse/html.ts and test/nurse/html.test.ts only. Start writing code right away.

1. In the monitor CSS: .tile is a flex column with 4px gap; .tile-label, .tile-value, .tile-change and .tile-trend are display block; .tile-value line-height 1.1; .tile-change 12px #9aa0a6; .tile-trend 12px weight 500. The monitor heading h2 uses color #9aa0a6 and no border under it.
2. Test: the CSS has .tile with flex-direction: column, and .tile-change with display: block.

Run the changed tests first, then the whole suite with coverage and npx tsc --noEmit. Everything must pass, no skipped tests.
