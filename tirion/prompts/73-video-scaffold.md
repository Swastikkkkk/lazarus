Morning handover SAMPLE video, part 1 of 2: the Remotion project skeleton. Prompt 71 tried everything at once and ran out of time, so this part is small. Work only inside video/. Do not change files outside video/. Free packages only: remotion, @remotion/cli, @remotion/transitions, @remotion/google-fonts, react, react-dom, typescript, @types/react.

Props shape, in video/src/types.ts:
`{ script: { patientName: string; date: string; headline: string; scenes: { id: string; card: { kind: "title" | "vitals" | "merged" | "failed" | "attention"; title: string; rows: string[] }; lines: { speaker: "triage" | "surgeon" | "nurse"; text: string }[] }[] }; audio: { sceneId: string; lineIndex: number; file: string; durationMs: number }[] }`. file is relative to video/public. A line with no audio lasts 3 seconds.

1. video/src/index.ts registers the root; video/src/Root.tsx has composition "Handover", 1920x1080, 30 fps, with calculateMetadata: each line = its audio + 0.5 s, each scene + 0.6 s at its start, plus a 2 s end card. A small exported pure function computes the timeline (scene and line start frames) so the components and calculateMetadata share it.
2. video/src/Handover.tsx: plain near-black background (#0b0d10), Poppins via @remotion/google-fonts, soft teal accent (#5fb3a8) used sparingly. Fixed zones, nothing overlaps:
   - y 40 to 110 header: "Lazarus night ward" left, patient name and date right, small and grey.
   - x 600 to 1840, y 160 to 820 card: kind label in small caps, large title, up to 5 rows at 40px or more, thin hairline dividers. For "vitals" each row is "label  before -> after" with the after value in the accent color.
   - x 80 to 540, y 200 to 820: leave a placeholder component Portraits.tsx that shows the three names and roles stacked (Dr. Triage / Triage, Dr. Scalpel / Surgeon, Nurse Night / Nurse), the speaker at full opacity and the others at 0.35. Part 2 adds the drawings.
   - y 900 to 1030 captions: speaker name small, then the line text, one or two lines, white on a dark band.
   - End card: the headline, then "Handover written by the Lazarus night crew".
   Each line plays its audio with Remotion's Audio from staticFile when it has one. Motion with spring and interpolate only: a short fade and slight rise when a card or caption appears. Nothing flashes.
3. video/sample-props.json with an empty audio array: patientName "request", date "2026-12-18", 4 scenes, 6 or 7 lines, about 90 to 110 words, from the real 2026-12-18 dry run, honest about the mistake:
   - title, nurse: the patient is request, a retired npm library; the crew worked about 35 minutes on a short test shift.
   - vitals, triage: npm audit findings 72 -> 36, outdated packages 17 -> 14, tests 1476 -> 1476 passing.
   - merged, surgeon: two fixes merged, J01 karma upgraded to 6.4.4 and J02 nyc changed to 3.1.0, both passed the SonarQube gate.
   - attention, surgeon then nurse: J02 was really a downgrade the planner should not have picked; Lazarus has been fixed since, and that nyc change needs a human review in the morning.
   headline: "Two fixes merged, one needs your review".
4. video/scripts/make-audio.mjs: node script, args <props> <out>. For each line run `python3 -m piper` with execFile argument arrays (never a shell string): voices triage en_US-ryan-medium, surgeon en_GB-alan-medium, nurse en_US-amy-medium, downloaded with `python3 -m piper.download_voices <voice> --data-dir .voices` when the .onnx file is missing; write public/audio/<sceneId>-<lineIndex>.wav; get durationMs with ffprobe; write the props with the audio array filled to <out>, creating its folder.
5. video/package.json scripts: "typecheck": "tsc --noEmit", "audio": "node scripts/make-audio.mjs sample-props.json out/props.json", "render": "remotion render src/index.ts Handover out/handover.mp4 --codec=h264 --crf=28 --props=out/props.json". video/tsconfig.json (strict, jsx react-jsx). video/.gitignore: node_modules, out, .voices, public/audio.

Check from inside video/: npm install, then npm run typecheck must pass. Do not render anything, do not download a browser or voices, and do not commit node_modules, out, voices or audio.
