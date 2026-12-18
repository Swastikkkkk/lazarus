The handover sample now renders (45.5 s) but the card text is far too big and spills out of the card over the captions, and the font is not Poppins. Fix the layout. Work only in video/src/Handover.tsx and video/src/timeline.ts. Under 40 lines changed.

1. Card rows (line 136): use a fixed fontSize of 44 with lineHeight 1.3 instead of `Math.max(40, 600 / rows)`. Each row is one line: whiteSpace nowrap, overflow hidden, textOverflow ellipsis. Rows sit in a column with a 20px gap and a thin hairline divider (1px, rgba(255,255,255,0.08)) between them. The card keeps width 1240 and height 660 and gets overflow hidden and padding 48, so nothing can leave it.
2. For "vitals" rows written as "label  before -> after": render the label left in white and "before → after" right-aligned in the same row, with the after value in the accent color.
3. Card title: fontSize 56, fontWeight 600, with 28px below it. Kind label stays small caps in the accent color.
4. Poppins really loaded: `import { loadFont } from "@remotion/google-fonts/Poppins"; const { fontFamily } = loadFont("normal", { weights: ["400", "600", "700"], subsets: ["latin"] });` at module level, and use that fontFamily on the root instead of the "Poppins, sans-serif" string.
5. Header: the right side shows "request · 2026-12-18" on one line, fontSize 20, grey, vertically centred with "Lazarus night ward" in the y 40 to 110 band, nothing clipped.
6. Captions: speaker label fontSize 18, line text fontSize 34, max two lines, inside y 900 to 1030.
7. timeline.ts: LINE_GAP_SECONDS 0.35 and SCENE_START_GAP_SECONDS 0.5, so the sample lands under 45 seconds.

Check from inside video/: npm install, then npm run typecheck must pass. Do not render.
