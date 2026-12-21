/**
 * The ICU monitor's drawing: the heartbeat trace and the vitals tiles as pure
 * functions over the monitor model.
 *
 * Step 2 of the hospital-monitor view: monitor.ts computes the numbers, this
 * module turns them into markup — an SVG heartbeat line with one shape per
 * beat, a dashed line at every shift handover, and the at-a-glance tiles.
 * Inline attributes only, no external assets, no scripts, and a neutral
 * palette (no red). Every dynamic string goes through escapeHtml, so a job id
 * like "<script>" renders as text, never as a running tag.
 */

import { escapeHtml } from "./html.js";
import type { Beat, MonitorModel } from "./monitor.js";

/** The trace's baseline y and the drawing's width in viewBox units. */
const BASELINE = 110;
const WIDTH = 1000;
/** No handover line is drawn past this x, so it stays inside the viewBox. */
const MAX_X = 990;
/** No shape's right edge is drawn past this x, so shapes stay inside the viewBox. */
const RIGHT_EDGE_LIMIT = 994;
/** A shape's left edge sits at least this many units after the previous shape's right edge. */
const MIN_EDGE_GAP = 6;

/** A coordinate rounded to one decimal, without a trailing ".0". */
function fmt(value: number): string {
  return String(Math.round(value * 10) / 10);
}

interface PositionedBeat {
  beat: Beat;
  /** The beat's x in the viewBox, shifted right so shapes never overlap or draw backwards. */
  x: number;
}

/**
 * Where each beat lands on the trace. Handovers sit at their offset. A job
 * shape spans from its left edge (x - lead) to its right edge (x + trail):
 * merged x-12 to x+18, no_safe_fix and needs_human x-6 to x+6. Each shape is
 * moved right until its left edge is at least MIN_EDGE_GAP units after the
 * previous shape's right edge, and x is capped so its right edge stays at or
 * below RIGHT_EDGE_LIMIT, so the path never draws backwards.
 */
function laidOut(beats: readonly Beat[]): PositionedBeat[] {
  let prevRight: number | undefined;
  return beats.map((beat) => {
    const raw = beat.offset * WIDTH;
    if (beat.kind === "handover") {
      return { beat, x: Math.min(raw, MAX_X) };
    }
    const lead = beat.kind === "merged" ? 12 : 6;
    const trail = beat.kind === "merged" ? 18 : 6;
    let x = raw;
    if (prevRight !== undefined && x - lead < prevRight + MIN_EDGE_GAP) {
      x = prevRight + MIN_EDGE_GAP + lead;
    }
    x = Math.min(x, RIGHT_EDGE_LIMIT - trail);
    prevRight = x + trail;
    return { beat, x };
  });
}

/** One beat's shape on the trace, as path segments around its x. */
function shapeFor(kind: "merged" | "no_safe_fix" | "needs_human", x: number): string {
  if (kind === "merged") {
    return (
      `L ${fmt(x - 12)} 110 L ${fmt(x - 8)} 102 L ${fmt(x - 4)} 110 ` +
      `L ${fmt(x - 2)} 120 L ${fmt(x)} 25 L ${fmt(x + 3)} 135 ` +
      `L ${fmt(x + 6)} 110 L ${fmt(x + 12)} 100 L ${fmt(x + 18)} 110`
    );
  }
  const dip = kind === "no_safe_fix" ? 98 : 128;
  return `L ${fmt(x - 6)} 110 L ${fmt(x)} ${dip} L ${fmt(x + 6)} 110`;
}

/** The heartbeat trace as an SVG path d: baseline, one shape per job beat. */
export function tracePath(beats: readonly Beat[]): string {
  const parts = [`M 0 ${BASELINE}`];
  for (const { beat, x } of laidOut(beats)) {
    if (beat.kind !== "handover") {
      parts.push(shapeFor(beat.kind, x));
    }
  }
  parts.push(`L ${WIDTH} ${BASELINE}`);
  return parts.join(" ");
}

/** The monitor as one inline SVG: the trace, handover lines, beat labels. */
export function monitorSvg(monitor: MonitorModel): string {
  const lines: string[] = [
    '<svg class="monitor-svg" viewBox="0 0 1000 180" preserveAspectRatio="none" width="100%" height="180">',
    `<path class="trace" d="${tracePath(monitor.beats)}" fill="none" stroke="#8fd6a6" stroke-width="2"/>`,
  ];
  for (const { beat, x } of laidOut(monitor.beats)) {
    const xText = fmt(x);
    if (beat.kind === "handover") {
      lines.push(`<line x1="${xText}" y1="20" x2="${xText}" y2="160" stroke="#5b6166" stroke-dasharray="4 4"/>`);
      lines.push(
        `<text class="beat-label" x="${xText}" y="172" fill="#9aa0a6" font-size="11" text-anchor="middle">handover</text>`,
      );
    } else {
      const label = escapeHtml(beat.job ?? beat.label);
      lines.push(
        `<text class="beat-label" x="${xText}" y="172" fill="#9aa0a6" font-size="11" text-anchor="middle">${label}</text>`,
      );
    }
  }
  lines.push("</svg>");
  return lines.join("\n");
}

/** The monitor's vitals tiles: one div per tile, every text escaped. */
export function monitorTiles(monitor: MonitorModel): string {
  const tiles = monitor.tiles.map((tile) => {
    let change = "";
    if (tile.before !== undefined && tile.after !== undefined) {
      change += `<span class="tile-change">before ${escapeHtml(tile.before)} after ${escapeHtml(tile.after)}</span>`;
      if (tile.trend !== undefined) {
        change += `<span class="tile-trend tile-trend-${tile.trend}">${escapeHtml(tile.trend)}</span>`;
      }
    }
    return (
      '<div class="tile">' +
      `<span class="tile-label">${escapeHtml(tile.label)}</span>` +
      `<span class="tile-value">${escapeHtml(tile.value)}</span>` +
      change +
      "</div>"
    );
  });
  return `<div class="monitor-tiles">${tiles.join("")}</div>`;
}
