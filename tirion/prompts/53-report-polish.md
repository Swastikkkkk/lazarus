Two small fixes to the morning report. Touch only src/nurse/markdown.ts, src/nurse/html.ts, src/nurse/chart.ts and their tests under test/nurse/. Under 60 lines.

1. The report text must not contain the em dash character (U+2014). Replace it in every string the report prints: markdown.ts line ~24 ("# Morning report — ...") becomes "# Morning report: <name>", line ~127 uses a colon, html.ts line ~32 "<title>Lazarus chart: <name></title>", chart.ts line ~341 uses ": " after the job id. Leave comments alone. Update any test that expected the old text.
2. "Chart source" prints the absolute log path (markdown.ts line ~77, html.ts line ~67). Print toRelativeLink(model.logProofPath) as a link when it is not null, with the file name as the link text; when it is null, print only the file name (path.basename), never the absolute path.

Add one test that renders a report and asserts it contains no U+2014 character, and one that the Chart source line holds no absolute path. Run test/nurse first, then the whole suite. Everything must pass, no skipped tests.
