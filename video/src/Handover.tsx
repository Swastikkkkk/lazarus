import React from "react";
import { Audio, Sequence, staticFile, interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";
import { Props } from "./types";
import { computeTimeline, getCurrentSceneAndLine } from "./timeline";
import { Portraits } from "./Portraits";
import { loadFont } from "@remotion/google-fonts/Poppins";

const { fontFamily } = loadFont("normal", { weights: ["400", "600", "700"], subsets: ["latin"] });

const ACCENT_COLOR = "#5fb3a8";
const BG_COLOR = "#0b0d10";
const TEXT_COLOR = "#ffffff";
const MUTED_COLOR = "#8899aa";
const CARD_BG = "#14181f";
const DIVIDER_COLOR = "rgba(255,255,255,0.08)";

export const Handover: React.FC<Props> = ({ script, audio }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { sceneTimelines } = computeTimeline({ script, audio });

  const { sceneIndex, lineIndex, isEndCard } = getCurrentSceneAndLine(frame, sceneTimelines);

  const currentScene = script.scenes[sceneIndex];
  const currentLine = lineIndex !== null ? currentScene?.lines[lineIndex] : null;

  const audioEntry = currentLine
    ? audio.find((a) => a.sceneId === currentScene.id && a.lineIndex === lineIndex)
    : null;

  const sceneProgress = currentScene
    ? spring({
        frame,
        fps,
        config: { damping: 20, stiffness: 150 },
      })
    : 0;

  const cardOpacity = interpolate(sceneProgress, [0, 0.3], [0, 1], { extrapolateLeft: "clamp" });
  const cardY = interpolate(sceneProgress, [0, 0.3], [20, 0], { extrapolateLeft: "clamp" });

  const captionOpacity = currentLine && lineIndex !== null
    ? spring({
        frame: frame - (sceneTimelines[sceneIndex]?.lineEntries[lineIndex]?.startFrame ?? 0),
        fps,
        config: { damping: 20, stiffness: 150 },
      })
    : 0;

  const kindLabels: Record<string, string> = {
    title: "PATIENT",
    vitals: "VITALS",
    merged: "MERGED",
    failed: "FAILED",
    attention: "ATTENTION",
  };

  const isTitleCard = currentScene?.card.kind === "title" && lineIndex === null;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        backgroundColor: BG_COLOR,
        color: TEXT_COLOR,
        fontFamily,
        overflow: "hidden",
        position: "relative",
      }}
    >
      {/* Header */}
      <div
        style={{
          position: "absolute",
          top: 40,
          left: 60,
          right: 60,
          height: 70,
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          fontSize: 20,
          color: MUTED_COLOR,
        }}
      >
        <div style={{ fontWeight: 500 }}>Lazarus night ward</div>
        <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
          request · {script.date}
        </div>
      </div>

      {/* Card */}
      {currentScene && (
        <div
          style={{
            position: "absolute",
            left: 600,
            top: 160 + cardY,
            width: 1240,
            height: 660,
            backgroundColor: CARD_BG,
            borderRadius: 8,
            padding: 48,
            display: "flex",
            flexDirection: "column",
            opacity: cardOpacity,
            transform: `translateY(${cardY}px)`,
            overflow: "hidden",
          }}
        >
          <div
            style={{
              fontSize: 14,
              fontWeight: 600,
              letterSpacing: "0.1em",
              textTransform: "uppercase",
              color: ACCENT_COLOR,
              marginBottom: 12,
            }}
          >
            {kindLabels[currentScene.card.kind] || currentScene.card.kind.toUpperCase()}
          </div>
          <div
            style={{
              fontSize: 56,
              fontWeight: 600,
              lineHeight: 1.2,
              marginBottom: 28,
            }}
          >
            {currentScene.card.title}
          </div>
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 20 }}>
            {currentScene.card.rows.map((row, i) => (
              <div
                key={i}
                style={{
                  fontSize: 44,
                  lineHeight: 1.3,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  paddingBottom: i < currentScene.card.rows.length - 1 ? 20 : 0,
                  borderBottom: i < currentScene.card.rows.length - 1 ? `1px solid ${DIVIDER_COLOR}` : "none",
                }}
              >
                {currentScene.card.kind === "vitals" && row.includes("->") ? (
                  <React.Fragment>
                    <span style={{ color: TEXT_COLOR }}>{row.split("->")[0].trim()}</span>
                    <span style={{ color: ACCENT_COLOR, fontWeight: 500, marginLeft: 16 }}>
                      {"\u2192"} {row.split("->")[1].trim()}
                    </span>
                  </React.Fragment>
                ) : (
                  <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{row}</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Portraits */}
      <Portraits
        currentSpeaker={currentLine?.speaker || "triage"}
        isTitleCard={isTitleCard}
        isEndCard={isEndCard}
      />

      {/* Captions */}
      {currentLine && (
        <div
          style={{
            position: "absolute",
            left: 80,
            top: 900,
            right: 80,
            maxHeight: 130,
            backgroundColor: "rgba(11, 13, 16, 0.9)",
            borderRadius: 8,
            padding: "20 32",
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            gap: 8,
            opacity: interpolate(captionOpacity, [0, 0.3], [0, 1], { extrapolateLeft: "clamp" }),
          }}
        >
          <div
            style={{
              fontSize: 18,
              fontWeight: 600,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              color: ACCENT_COLOR,
            }}
          >
            {currentLine.speaker.charAt(0).toUpperCase() + currentLine.speaker.slice(1)}
          </div>
          <div style={{ fontSize: 34, lineHeight: 1.3, fontWeight: 400, maxHeight: "2.6em", overflow: "hidden", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical" }}>
            {currentLine.text}
          </div>
        </div>
      )}

      {/* Audio */}
      {sceneTimelines.flatMap((scene, sceneIndex) =>
        scene.lineEntries
          .filter((entry) =>
            audio.some(
              (a) => a.sceneId === script.scenes[sceneIndex].id && a.lineIndex === entry.lineIndex
            )
          )
          .map((entry) => {
            const audioEntry = audio.find(
              (a) => a.sceneId === script.scenes[sceneIndex].id && a.lineIndex === entry.lineIndex
            );
            return (
              <Sequence
                key={`${sceneIndex}-${entry.lineIndex}`}
                from={entry.startFrame}
                durationInFrames={entry.endFrame - entry.startFrame}
              >
                <Audio src={staticFile(`audio/${audioEntry!.file}`)} />
              </Sequence>
            );
          })
      )}

      {/* End Card */}
      {isEndCard && (
        <div
          style={{
            position: "absolute",
            inset: 0,
            backgroundColor: BG_COLOR,
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            alignItems: "center",
            gap: 24,
            textAlign: "center",
            padding: 60,
          }}
        >
          <div style={{ fontSize: 56, fontWeight: 700, lineHeight: 1.2, maxWidth: 1400 }}>
            {script.headline}
          </div>
          <div style={{ fontSize: 24, color: MUTED_COLOR, fontWeight: 400 }}>
            Handover written by the Lazarus night crew
          </div>
        </div>
      )}
    </div>
  );
};