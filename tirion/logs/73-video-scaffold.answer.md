All files created and `npm run typecheck` passes. Here's a summary:

**Created in `video/`:**
- `src/types.ts` — Props, TimelineEntry, SceneTimeline interfaces
- `src/timeline.ts` — `computeTimeline()` and `getCurrentSceneAndLine()` pure functions
- `src/Root.tsx` — Registers "Handover" composition (1920×1080, 30fps) with `calculateMetadata` using shared timeline
- `src/index.ts` — Exports Root
- `src/Handover.tsx` — Main component with fixed zones: header (y40-110), card (x600-1840,y160-820), portraits placeholder (x80-540,y200-820), captions (y900-1030), end card; spring/interpolate animations; Audio playback
- `src/Portraits.tsx` — Placeholder showing three roles (Dr. Triage, Dr. Scalpel, Nurse Night) with speaker highlight
- `sample-props.json` — 4 scenes, 6 lines, ~100 words from the 2026-12-18 dry run, empty audio array
- `scripts/make-audio.mjs` — Node script using `python3 -m piper` with execFile arrays, downloads voices to `.voices/`, writes WAVs to `public/audio/`, fills audio array with durations via ffprobe
- `package.json` — Scripts: `typecheck`, `audio`, `render`; deps: remotion, @remotion/cli, @remotion/google-fonts, @remotion/transitions, @remotion/media-utils, react, react-dom
- `tsconfig.json` — Strict, jsx: react-jsx, moduleResolution: bundler
- `.gitignore` — node_modules, out, .voices, public/audio

**Verification:** `npm install` and `npm run typecheck` both pass inside `video/`.