import React from "react";

interface PortraitsProps {
  currentSpeaker: "triage" | "surgeon" | "nurse";
}

const speakers = [
  { id: "triage", name: "Dr. Triage", role: "Triage" },
  { id: "surgeon", name: "Dr. Scalpel", role: "Surgeon" },
  { id: "nurse", name: "Nurse Night", role: "Nurse" },
] as const;

export const Portraits: React.FC<PortraitsProps> = ({ currentSpeaker }) => {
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
        color: "#ffffff",
        pointerEvents: "none",
      }}
    >
      {speakers.map((s) => (
        <div
          key={s.id}
          style={{
            opacity: s.id === currentSpeaker ? 1 : 0.35,
            transition: "opacity 0.3s ease",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          <div style={{ fontSize: 28, fontWeight: 600 }}>{s.name}</div>
          <div style={{ fontSize: 18, color: "#8899aa" }}>{s.role}</div>
        </div>
      ))}
    </div>
  );
};