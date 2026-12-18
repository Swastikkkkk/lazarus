All checks pass. Here's the summary:

**Changes made to `video/src/Handover.tsx`:**
1. Added `Sequence` and `staticFile` imports from remotion
2. Replaced the single conditional `<Audio>` with a flatMap over all `sceneTimelines` that renders a `<Sequence>` with `<Audio src={staticFile(...)}/>` for every line entry that has an audio file
3. Each `Sequence` uses `from={entry.startFrame}` and `durationInFrames={entry.endFrame - entry.startFrame}` from `computeTimeline`
4. No `startFrom` or `endAt` on the Audio component (which was trimming the audio file itself)

**Verification:**
- `npm install` in `video/` ✓
- `npm run typecheck` in `video/` ✓
- `npm install` in root ✓
- `npm run build` ✓
- `npm test` — 742 tests passed ✓
- `npm run test:coverage` — 96.13% statements coverage ✓