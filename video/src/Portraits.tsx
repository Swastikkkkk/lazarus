import React from "react";
import { interpolate, spring, useCurrentFrame } from "remotion";

interface PortraitsProps {
  currentSpeaker: "triage" | "surgeon" | "nurse";
  isTitleCard?: boolean;
  isEndCard?: boolean;
}

const speakers = [
  { id: "triage", name: "Dr. Triage", role: "Triage" },
  { id: "surgeon", name: "Dr. Scalpel", role: "Surgeon" },
  { id: "nurse", name: "Nurse Night", role: "Nurse" },
] as const;

const GREY_DARK = "#2a2f36";
const GREY_MID = "#3a414a";
const GREY_LINE = "#8b95a1";
const TEAL = "#5fb3a8";
const WHITE = "#ffffff";
const ROLE_GREY = "#8899aa";

function PortraitTriage({ opacity, showRing, ringProgress, voiceLevel }: { opacity: number; showRing: boolean; ringProgress: number; voiceLevel: number }) {
  return (
    <g opacity={opacity}>
      {/* Ring */}
      {showRing && ringProgress > 0 && (
        <ellipse
          cx={150}
          cy={85}
          rx={110 * ringProgress + 10}
          ry={75 * ringProgress + 10}
          fill="none"
          stroke={TEAL}
          strokeWidth={2}
          opacity={ringProgress * 0.8}
        />
      )}
      {/* Shoulders */}
      <path
        d="M 50 160 Q 150 140 250 160 L 250 170 L 50 170 Z"
        fill={GREY_DARK}
        stroke={GREY_LINE}
        strokeWidth={1.5}
      />
      {/* Neck */}
      <rect x={130} y={110} width={40} height={30} fill={GREY_DARK} stroke={GREY_LINE} strokeWidth={1.5} rx={2} />
      {/* Head */}
      <ellipse cx={150} cy={70} rx={55} ry={60} fill={GREY_DARK} stroke={GREY_LINE} strokeWidth={1.5} />
      {/* Stethoscope */}
      <path
        d="M 150 110 Q 150 100 130 95 Q 110 90 90 95 Q 70 100 70 115"
        fill="none"
        stroke={GREY_LINE}
        strokeWidth={2}
        strokeLinecap="round"
      />
      <circle cx={90} cy={115} r={8} fill="none" stroke={GREY_LINE} strokeWidth={2} />
      <circle cx={90} cy={115} r={4} fill={GREY_MID} />
      <path
        d="M 150 110 Q 150 100 170 95 Q 190 90 210 95 Q 230 100 230 115"
        fill="none"
        stroke={GREY_LINE}
        strokeWidth={2}
        strokeLinecap="round"
      />
      <circle cx={210} cy={115} r={8} fill="none" stroke={GREY_LINE} strokeWidth={2} />
      <circle cx={210} cy={115} r={4} fill={GREY_MID} />
    </g>
  );
}

function PortraitScalpel({ opacity, showRing, ringProgress, voiceLevel }: { opacity: number; showRing: boolean; ringProgress: number; voiceLevel: number }) {
  return (
    <g opacity={opacity}>
      {/* Ring */}
      {showRing && ringProgress > 0 && (
        <ellipse
          cx={150}
          cy={85}
          rx={110 * ringProgress + 10}
          ry={75 * ringProgress + 10}
          fill="none"
          stroke={TEAL}
          strokeWidth={2}
          opacity={ringProgress * 0.8}
        />
      )}
      {/* Shoulders */}
      <path
        d="M 50 160 Q 150 140 250 160 L 250 170 L 50 170 Z"
        fill={GREY_DARK}
        stroke={GREY_LINE}
        strokeWidth={1.5}
      />
      {/* Neck */}
      <rect x={130} y={110} width={40} height={30} fill={GREY_DARK} stroke={GREY_LINE} strokeWidth={1.5} rx={2} />
      {/* Head */}
      <ellipse cx={150} cy={70} rx={55} ry={60} fill={GREY_DARK} stroke={GREY_LINE} strokeWidth={1.5} />
      {/* Surgical cap */}
      <path
        d="M 95 25 Q 150 10 205 25 Q 220 45 210 65 Q 150 80 90 65 Q 80 45 95 25 Z"
        fill={GREY_MID}
        stroke={GREY_LINE}
        strokeWidth={1.5}
      />
      <line x1={95} y1={35} x2={205} y2={35} stroke={GREY_LINE} strokeWidth={1} strokeDasharray="4 4" />
      {/* Mask */}
      <path
        d="M 100 95 Q 150 85 200 95 Q 200 110 150 115 Q 100 110 100 95 Z"
        fill={GREY_MID}
        stroke={GREY_LINE}
        strokeWidth={1.5}
      />
      <line x1={115} y1={100} x2={135} y2={100} stroke={GREY_LINE} strokeWidth={1} />
      <line x1={115} y1={105} x2={135} y2={105} stroke={GREY_LINE} strokeWidth={1} />
      <line x1={165} y1={100} x2={185} y2={100} stroke={GREY_LINE} strokeWidth={1} />
      <line x1={165} y1={105} x2={185} y2={105} stroke={GREY_LINE} strokeWidth={1} />
    </g>
  );
}

function PortraitNurse({ opacity, showRing, ringProgress, voiceLevel }: { opacity: number; showRing: boolean; ringProgress: number; voiceLevel: number }) {
  return (
    <g opacity={opacity}>
      {/* Ring */}
      {showRing && ringProgress > 0 && (
        <ellipse
          cx={150}
          cy={85}
          rx={110 * ringProgress + 10}
          ry={75 * ringProgress + 10}
          fill="none"
          stroke={TEAL}
          strokeWidth={2}
          opacity={ringProgress * 0.8}
        />
      )}
      {/* Shoulders */}
      <path
        d="M 50 160 Q 150 140 250 160 L 250 170 L 50 170 Z"
        fill={GREY_DARK}
        stroke={GREY_LINE}
        strokeWidth={1.5}
      />
      {/* Neck */}
      <rect x={130} y={110} width={40} height={30} fill={GREY_DARK} stroke={GREY_LINE} strokeWidth={1.5} rx={2} />
      {/* Head */}
      <ellipse cx={150} cy={70} rx={55} ry={60} fill={GREY_DARK} stroke={GREY_LINE} strokeWidth={1.5} />
      {/* Nurse cap */}
      <path
        d="M 95 30 Q 150 15 205 30 L 205 55 Q 150 40 95 55 Z"
        fill={WHITE}
        stroke={GREY_LINE}
        strokeWidth={1.5}
        opacity={0.95}
      />
      {/* Cross on cap */}
      <line x1={145} y1={32} x2={155} y2={32} stroke={GREY_DARK} strokeWidth={2.5} />
      <line x1={150} y1={27} x2={150} y2={37} stroke={GREY_DARK} strokeWidth={2.5} />
      {/* Cap strap */}
      <line x1={95} y1={55} x2={80} y2={70} stroke={GREY_LINE} strokeWidth={1.5} strokeLinecap="round" />
      <line x1={205} y1={55} x2={220} y2={70} stroke={GREY_LINE} strokeWidth={1.5} strokeLinecap="round" />
    </g>
  );
}

const PortraitComponents = {
  triage: PortraitTriage,
  surgeon: PortraitScalpel,
  nurse: PortraitNurse,
} as const;

export const Portraits: React.FC<PortraitsProps> = ({ currentSpeaker, isTitleCard, isEndCard }) => {
  const frame = useCurrentFrame();
  const onCard = isTitleCard || isEndCard;
  const baseOpacity = onCard ? 0.6 : 0.35;

  return (
    <div
      style={{
        position: "absolute",
        left: 80,
        top: 200,
        width: 460,
        height: 620,
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-start",
        gap: 40,
        fontFamily: "Poppins, sans-serif",
        color: WHITE,
        pointerEvents: "none",
      }}
    >
      {speakers.map((s) => {
        const isCurrent = s.id === currentSpeaker && !onCard;
        const opacity = onCard ? 0.6 : (isCurrent ? 1 : 0.35);
        
        // Ring animation with spring
        const ringProgress = isCurrent
          ? spring({
              frame,
              fps: 30,
              config: { damping: 15, stiffness: 120 },
            })
          : 0;
        const showRing = isCurrent && ringProgress > 0.01;
        
        // Voice level: 5 bars with sine wave based on frame
        const voiceLevel = isCurrent
          ? interpolate(Math.sin(frame * 0.3), [-1, 1], [0.3, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" })
          : 0;

        const PortraitComponent = PortraitComponents[s.id as keyof typeof PortraitComponents];

        return (
          <div
            key={s.id}
            style={{
              opacity,
              transition: "opacity 0.3s ease",
              display: "flex",
              flexDirection: "column",
              gap: 8,
              alignItems: "flex-start",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
              <svg width={300} height={170} viewBox="0 0 300 170" style={{ flexShrink: 0 }}>
                <PortraitComponent
                  opacity={1}
                  showRing={showRing}
                  ringProgress={ringProgress}
                  voiceLevel={voiceLevel}
                />
              </svg>
              <div style={{ display: "flex", flexDirection: "column", gap: 2, marginTop: 20 }}>
                <div style={{ fontSize: 28, fontWeight: 600, lineHeight: 1.2 }}>{s.name}</div>
                <div style={{ fontSize: 20, color: ROLE_GREY, lineHeight: 1.2 }}>{s.role}</div>
                {/* Voice level bars */}
                {isCurrent && (
                  <div style={{ display: "flex", gap: 3, marginTop: 4, height: 24, alignItems: "flex-end" }}>
                    {[0, 1, 2, 3, 4].map((i) => (
                      <div
                        key={i}
                        style={{
                          width: 3,
                          height: 4 + voiceLevel * 20 * Math.sin((frame + i * 8) * 0.5),
                          backgroundColor: TEAL,
                          borderRadius: 1.5,
                          opacity: 0.6 + voiceLevel * 0.4,
                        }}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};