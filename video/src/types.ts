export interface Props {
  script: {
    patientName: string;
    date: string;
    headline: string;
    scenes: {
      id: string;
      card: {
        kind: "title" | "vitals" | "merged" | "failed" | "attention";
        title: string;
        rows: string[];
      };
      lines: {
        speaker: "triage" | "surgeon" | "nurse";
        text: string;
      }[];
    }[];
  };
  audio: {
    sceneId: string;
    lineIndex: number;
    file: string;
    durationMs: number;
  }[];
  [key: string]: unknown;
}

export interface TimelineEntry {
  sceneIndex: number;
  lineIndex: number;
  startFrame: number;
  endFrame: number;
}

export interface SceneTimeline {
  sceneStartFrame: number;
  sceneEndFrame: number;
  lineEntries: TimelineEntry[];
}