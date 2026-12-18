The handover video still does not render: Remotion fails with "Received a status code of 404 while downloading http://localhost:3000/audio/title-0.wav". In video/src/Handover.tsx the Audio near line 205 uses a bare relative src `audio/${audioEntry.file}` instead of staticFile, and it passes the line's absolute startFrame and endFrame as startFrom and endAt, which trim the audio file itself, so most lines would be silent even with the right path. The WAV files are written to video/public/audio by scripts/make-audio.mjs and that part works. Work only in video/src/Handover.tsx. Under 30 lines changed.

1. Remove the single conditional Audio. Instead, for every scene and line that has an audio entry, render `<Sequence from={line startFrame} durationInFrames={endFrame - startFrame}><Audio src={staticFile(`audio/${entry.file}`)} /></Sequence>`, using the frames from computeTimeline. No startFrom or endAt.
2. Import Sequence and staticFile from remotion. Nothing else changes.

Check from inside video/: npm install, then npm run typecheck must pass. Do not render.
