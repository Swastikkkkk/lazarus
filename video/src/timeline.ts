import { Props, SceneTimeline, TimelineEntry } from "./types";

const FPS = 30;
const LINE_GAP_SECONDS = 0.35;
const SCENE_START_GAP_SECONDS = 0.5;
const END_CARD_SECONDS = 2;

export function computeTimeline(props: Props): {
  sceneTimelines: SceneTimeline[];
  totalFrames: number;
  totalDurationSeconds: number;
} {
  const sceneTimelines: SceneTimeline[] = [];
  let currentFrame = 0;

  for (let sceneIndex = 0; sceneIndex < props.script.scenes.length; sceneIndex++) {
    const scene = props.script.scenes[sceneIndex];
    const sceneStartFrame = currentFrame + Math.round(SCENE_START_GAP_SECONDS * FPS);
    currentFrame = sceneStartFrame;

    const lineEntries: TimelineEntry[] = [];

    for (let lineIndex = 0; lineIndex < scene.lines.length; lineIndex++) {
      const line = scene.lines[lineIndex];
      const audioEntry = props.audio.find(
        (a) => a.sceneId === scene.id && a.lineIndex === lineIndex
      );

      const lineDurationSeconds = audioEntry
        ? audioEntry.durationMs / 1000
        : 3;
      const lineDurationFrames = Math.round(lineDurationSeconds * FPS);

      const startFrame = currentFrame;
      const endFrame = currentFrame + lineDurationFrames;

      lineEntries.push({
        sceneIndex,
        lineIndex,
        startFrame,
        endFrame,
      });

      currentFrame = endFrame + Math.round(LINE_GAP_SECONDS * FPS);
    }

    const sceneEndFrame = currentFrame;
    sceneTimelines.push({
      sceneStartFrame,
      sceneEndFrame,
      lineEntries,
    });
  }

  const endCardFrames = Math.round(END_CARD_SECONDS * FPS);
  const totalFrames = currentFrame + endCardFrames;
  const totalDurationSeconds = totalFrames / FPS;

  return {
    sceneTimelines,
    totalFrames,
    totalDurationSeconds,
  };
}

export function getCurrentSceneAndLine(
  frame: number,
  sceneTimelines: SceneTimeline[]
): { sceneIndex: number; lineIndex: number | null; isEndCard: boolean } {
  for (let i = 0; i < sceneTimelines.length; i++) {
    const scene = sceneTimelines[i];
    if (frame >= scene.sceneStartFrame && frame < scene.sceneEndFrame) {
      for (const entry of scene.lineEntries) {
        if (frame >= entry.startFrame && frame < entry.endFrame) {
          return { sceneIndex: i, lineIndex: entry.lineIndex, isEndCard: false };
        }
      }
      return { sceneIndex: i, lineIndex: null, isEndCard: false };
    }
  }
  return { sceneIndex: sceneTimelines.length - 1, lineIndex: null, isEndCard: true };
}