/**
 * The ICU monitor's numbers for a night.
 *
 * Step 1 of the hospital-monitor view: the beats (the night's milestones —
 * merges, honest refusals, jobs handed to a person, shift handovers) and the
 * tiles (the counts the monitor shows at a glance). No rendering lives here:
 * this module only computes the numbers, so the HTML view can come later
 * without touching them.
 *
 * Pure functions over the ordered events, tolerant of missing or malformed
 * fields: an unreadable number is "unknown", never a crash.
 */

import { detailString, type NightEvent } from "./events.js";
import type { MorningModel } from "./chart.js";

/** What the monitor reads from the chart's model: the night's window and its two counters. */
export type MonitorInput = Pick<MorningModel, "admittedAt" | "dischargedAt" | "hoursOnShift" | "restarts">;

/** One milestone of the night on the monitor's trace. */
export interface Beat {
  /** ISO timestamp of the event. */
  at: string;
  /** Where the beat falls between the night's start and end, 0..1, clamped; 0 when either end is unknown. */
  offset: number;
  kind: "merged" | "no_safe_fix" | "needs_human" | "handover";
  /** The job id for job beats; absent for handovers. */
  job?: string;
  /** The job id for job beats, "handover" for a shift handover. */
  label: string;
}

/** One at-a-glance number on the monitor. */
export interface Tile {
  key: string;
  label: string;
  value: string;
  /** The first measurement, "unknown" when the log never recorded one. */
  before?: string;
  /** The last measurement, "unknown" when the log never recorded one. */
  after?: string;
  /** How the number moved; lower is better for warning tiles. Absent when unreadable. */
  trend?: "better" | "worse" | "same";
}

/** The monitor's whole model: the night's window, its beats and its tiles. */
export interface MonitorModel {
  startedAt: string | null;
  endedAt: string | null;
  beats: Beat[];
  tiles: Tile[];
}

/** Builds the monitor model from the ordered events and the chart's window numbers. */
export function buildMonitor(ordered: readonly NightEvent[], model: MonitorInput): MonitorModel {
  const startedAt = model.admittedAt;
  const endedAt = model.dischargedAt;
  const beats = collectBeats(ordered, startedAt, endedAt);
  const tiles = buildTiles(ordered, beats, model);
  return { startedAt, endedAt, beats, tiles };
}

interface PositionedBeat {
  beat: Beat;
  /** Position in the ordered list, so equal timestamps keep their log order. */
  position: number;
}

/**
 * One beat per merge, per honest refusal, per shift handover, and per job that
 * needs a person — only the last needs-human event of a job, and none for a
 * job that merged later. Sorted by time.
 */
function collectBeats(ordered: readonly NightEvent[], startedAt: string | null, endedAt: string | null): Beat[] {
  const positioned: PositionedBeat[] = [];
  for (let position = 0; position < ordered.length; position++) {
    const event = ordered[position];
    if (event === undefined) {
      continue;
    }
    if (event.event === "job.merged" || event.event === "job.no_safe_fix") {
      const job = event.job ?? detailString(event, "jobId");
      if (job === undefined) {
        continue;
      }
      positioned.push({
        position,
        beat: {
          at: event.ts,
          offset: offsetOf(event.ts, startedAt, endedAt),
          kind: event.event === "job.merged" ? "merged" : "no_safe_fix",
          job,
          label: job,
        },
      });
      continue;
    }
    if (event.event === "night.resumed") {
      positioned.push({
        position,
        beat: { at: event.ts, offset: offsetOf(event.ts, startedAt, endedAt), kind: "handover", label: "handover" },
      });
    }
  }

  // The last needs-human event per job, and the last merge per job, so a job
  // that merged later keeps only its merge beat.
  const lastNeedsHuman = new Map<string, number>();
  const lastMerge = new Map<string, number>();
  for (let position = 0; position < ordered.length; position++) {
    const event = ordered[position];
    if (event === undefined || event.job === undefined) {
      continue;
    }
    if (event.event === "job.needs_human") {
      lastNeedsHuman.set(event.job, position);
    } else if (event.event === "job.merged") {
      lastMerge.set(event.job, position);
    }
  }
  for (const [job, position] of lastNeedsHuman) {
    const mergePosition = lastMerge.get(job);
    if (mergePosition !== undefined && mergePosition > position) {
      continue;
    }
    const event = ordered[position];
    if (event === undefined) {
      continue;
    }
    positioned.push({
      position,
      beat: {
        at: event.ts,
        offset: offsetOf(event.ts, startedAt, endedAt),
        kind: "needs_human",
        job,
        label: job,
      },
    });
  }

  positioned.sort((left, right) => left.beat.at.localeCompare(right.beat.at) || left.position - right.position);
  return positioned.map((entry) => entry.beat);
}

/**
 * Where an event falls between the night's start and end, 0..1, clamped. Zero
 * when either end is unknown, unparseable, or the window does not move.
 */
function offsetOf(at: string, startedAt: string | null, endedAt: string | null): number {
  if (startedAt === null || endedAt === null) {
    return 0;
  }
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  const time = Date.parse(at);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(time) || end <= start) {
    return 0;
  }
  return Math.min(1, Math.max(0, (time - start) / (end - start)));
}

/** The eight tiles in the monitor's fixed order. */
function buildTiles(ordered: readonly NightEvent[], beats: readonly Beat[], model: MonitorInput): Tile[] {
  const vitals = vitalsCounts(ordered);
  const count = (kind: Beat["kind"]): string => String(beats.filter((beat) => beat.kind === kind).length);
  return [
    warningTile("critical", "Critical warnings", (counts) => counts.critical, vitals.before, vitals.after),
    warningTile("high", "High warnings", (counts) => counts.high, vitals.before, vitals.after),
    warningTile("total", "All warnings", totalOf, vitals.before, vitals.after),
    { key: "merged", label: "Merged", value: count("merged") },
    { key: "no_safe_fix", label: "No safe fix", value: count("no_safe_fix") },
    { key: "needs_human", label: "Needs a person", value: count("needs_human") },
    { key: "hours", label: "Hours on shift", value: hoursLabel(model.hoursOnShift) },
    { key: "handovers", label: "Shift handovers", value: restartsLabel(model.restarts) },
  ];
}

/** The audit severity counts of one triage.vitals detail, each unreadable field null. */
interface AuditCounts {
  low: number | null;
  moderate: number | null;
  high: number | null;
  critical: number | null;
}

const UNKNOWN_COUNTS: AuditCounts = { low: null, moderate: null, high: null, critical: null };

/** The counts of the first triage.vitals ("before") and of the last one ("after"). */
function vitalsCounts(ordered: readonly NightEvent[]): { before: AuditCounts; after: AuditCounts } {
  const vitals = ordered.filter((event) => event.event === "triage.vitals");
  return { before: countsOf(vitals[0]), after: countsOf(vitals.at(-1)) };
}

function countsOf(event: NightEvent | undefined): AuditCounts {
  if (event === undefined) {
    return { ...UNKNOWN_COUNTS };
  }
  const audit = asRecord(asRecord(event.detail)?.audit);
  const counts = asRecord(audit?.counts);
  return {
    low: finiteNumber(counts?.low),
    moderate: finiteNumber(counts?.moderate),
    high: finiteNumber(counts?.high),
    critical: finiteNumber(counts?.critical),
  };
}

/** The sum of the four severities; unreadable when any one of them is. */
function totalOf(counts: AuditCounts): number | null {
  if (counts.low === null || counts.moderate === null || counts.high === null || counts.critical === null) {
    return null;
  }
  return counts.low + counts.moderate + counts.high + counts.critical;
}

function warningTile(
  key: string,
  label: string,
  read: (counts: AuditCounts) => number | null,
  before: AuditCounts,
  after: AuditCounts,
): Tile {
  const beforeValue = read(before);
  const afterValue = read(after);
  const shown = afterValue ?? beforeValue;
  const tile: Tile = {
    key,
    label,
    value: shown === null ? "unknown" : String(shown),
    before: beforeValue === null ? "unknown" : String(beforeValue),
    after: afterValue === null ? "unknown" : String(afterValue),
  };
  const trend = trendOf(beforeValue, afterValue);
  return trend === undefined ? tile : { ...tile, trend };
}

/** How a warning count moved; lower is better. Absent without both sides. */
function trendOf(before: number | null, after: number | null): Tile["trend"] {
  if (before === null || after === null) {
    return undefined;
  }
  if (after < before) {
    return "better";
  }
  if (after > before) {
    return "worse";
  }
  return "same";
}

function hoursLabel(hours: number | null): string {
  return typeof hours === "number" && Number.isFinite(hours) ? hours.toFixed(1) : "unknown";
}

function restartsLabel(restarts: number): string {
  return Number.isFinite(restarts) ? String(restarts) : "unknown";
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
