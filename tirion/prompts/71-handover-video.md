Morning handover, the video. Build a small Remotion project in video/ that turns the night's handover script into a short story video with three original hospital characters. Work only inside video/. Do not change files outside video/. Remotion is free for individuals; use only free packages: remotion, @remotion/cli, @remotion/transitions, @remotion/google-fonts, react, react-dom, typescript, @types/react.

Input: a props JSON with this shape (define it in video/src/types.ts):
`{ script: { patientName: string; headline: string; scenes: { id: string; card: { kind: "title" | "vitals" | "merged" | "failed" | "attention"; title: string; rows: string[] }; lines: { speaker: "triage" | "surgeon" | "nurse"; text: string }[] }[] }; audio: { sceneId: string; lineIndex: number; file: string; durationMs: number }[] }`. file is relative to video/public. A line with no audio entry lasts 3.5 seconds.

Requirements:
1. Composition "Handover", 1920x1080, 30 fps. calculateMetadata sets the duration from the props: each line lasts its audio duration plus 0.9 seconds of quiet, each scene adds 1 second at its start for the card to appear, plus a 2 second end card. Slow, calm pacing: nothing flashes or moves fast.
2. Layout per scene, fixed zones so nothing overlaps:
   - y 0 to 120: a thin top bar with "Lazarus night ward" and the patient name.
   - y 140 to 820, x 560 to 1840: the scene card, drawn as a hospital chart on a clipboard or a ward monitor, with its title and up to 5 rows in large readable text (rows at least 40px).
   - x 60 to 520, y 260 to 820: the speaking character, large; the other two shown small and dimmed at the bottom of this zone.
   - y 880 to 1040: the caption band, a plain dark band across the width, showing the current line's text and the speaker's name. Captions live only in this band and never cover the card or the characters.
3. The three characters are original flat SVG drawings made in code, no images and no copyrighted characters: Dr. Triage (round glasses, stethoscope, clipboard), Dr. Scalpel (surgical cap and mask, holding a small scalpel), Nurse Night (nurse cap with a small moon, coffee cup). While a character speaks, its mouth (or mask) moves gently and it bobs a few pixels; others stay still.
4. Look: plain neutral dark background (no colored gradients or glows), one calm accent color for the whole video, Poppins from @remotion/google-fonts. Use Remotion's interpolate and spring for motion and @remotion/transitions fade between scenes (about 15 frames). The end card shows the headline and "Made by the Lazarus night crew".
5. Audio: each line plays its file with Remotion's Audio from staticFile, starting with that line.
6. video/package.json scripts: "typecheck": "tsc --noEmit", "render": "remotion render src/index.ts Handover out/handover.mp4 --codec=h264 --crf=30", "still": "remotion still src/index.ts Handover out/still.png --frame=60". Add video/sample-props.json with a 4-scene example script and no audio, and make the composition's defaultProps read it. Add video/.gitignore for node_modules and out.

Check from inside video/: npm install, npm run typecheck must pass, and npm run still -- --props=sample-props.json must write a PNG. Do not commit node_modules or out/. Keep the code tidy and small, split into a few components.
