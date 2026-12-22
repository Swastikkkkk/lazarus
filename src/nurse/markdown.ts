/**
 * The morning report in Markdown.
 *
 * One renderer, pure: the model in, the report text out. The sections come in
 * the chart's fixed order — shift, vitals, timeline, treatment log,
 * complications (listed before the other problem sections), what failed,
 * needs a doctor — and every number links to its proof.
 */

import path from "node:path";
import type { Complication, MorningModel, TreatmentEntry, NoSafeFixEntry, SkippedNoSafeFixEntry, JobNoSafeFixEntry } from "./chart.js";
import { formatDurationSeconds, noSafeFixJobLabel } from "./chart.js";
import type { NoSafeFixEntry as KnownNoSafeFixEntry } from "../memory/no-safe-fix.js";
import type { VitalsRow } from "./vitals.js";
import type { GateCondition } from "../agents/gate.js";
import type { NurseNote } from "./nurse-agent.js";

/** Renders the whole morning report as Markdown text. */
export function renderMorningMarkdown(
  model: MorningModel,
  nurseNote?: NurseNote,
  nursePath?: string,
  nurseReason?: string,
): string {
  const parts: string[] = [];
  parts.push(`# Morning report: ${escapeMarkdown(model.patientName)}`);
  if (nurseNote) {
    const attribution = nursePath === "agent" ? "(written by the model)" : `(written without the model: ${nurseReason ?? "unknown reason"})`;
    parts.push(renderNurseSection(nurseNote, attribution));
  }
  parts.push(renderShiftSection(model));
  parts.push(renderVitalsSection(model.vitalsRows));
  parts.push(renderTimelineSection(model));
  parts.push(renderTreatmentSection(model.treatments));
  parts.push(renderComplicationsSection(model.complications));
  parts.push(renderFailuresSection(model.failures));
  parts.push(renderDoctorSection(model.doctor));
  parts.push(renderNoSafeFixSection(model.noSafeFix, model.jobNoSafeFix ?? []));
  const skippedSection = renderSkippedNoSafeFixSection(model.skippedNoSafeFix);
  if (skippedSection) parts.push(skippedSection);
  const knownSection = renderKnownNoSafeFixSection(model.knownNoSafeFix);
  if (knownSection) parts.push(knownSection);
  return `${parts.join("\n\n").trimEnd()}\n`;
}

function renderNurseSection(note: NurseNote, attribution: string): string {
  const lines = ["## Nurse's note", ``, attribution, ``];
  lines.push(`**Headline:** ${escapeMarkdown(note.headline)}`);
  if (note.notes.length > 0) {
    lines.push(``, "**Notes:**");
    for (const n of note.notes) {
      lines.push(`- ${escapeMarkdown(n)}`);
    }
  }
  if (note.nextNight.length > 0) {
    lines.push(``, "**Next night:**");
    for (const n of note.nextNight) {
      lines.push(`- ${escapeMarkdown(n)}`);
    }
  }
  return lines.join("\n");
}

function renderShiftSection(model: MorningModel): string {
  const lines = ["## Shift"];
  lines.push(`- Admitted: ${model.admittedAt ?? "unknown"}`);
  lines.push(
    model.dischargedAt === null
      ? "- Discharged: still on shift (the log ends without night.finished)"
      : `- Discharged: ${model.dischargedAt}`,
  );
  lines.push(
    model.hoursOnShift === null
      ? "- Hours on shift: unknown"
      : `- Hours on shift: [${model.hoursOnShift}](${linkTarget(model.logProofPath)})`,
  );
  lines.push(
    `- Restarts survived: [${model.restarts}](${linkTarget(model.logProofPath)}) (count of night.resumed events)`,
  );
  // Only a night whose restarts stated their gaps gets the line: no stated gap,
  // no line, so reports of nights without restarts stay exactly as they were.
  if (typeof model.restartsDownSeconds === "number") {
    lines.push(
      `- Time down between restarts: [${formatDurationSeconds(model.restartsDownSeconds)}](${linkTarget(model.logProofPath)})`,
    );
  }
  lines.push(
    `- Planner: trace ${model.planner.traceId ?? "none"}, path ${model.planner.path ?? "unknown"}`,
  );
  if (model.logProofPaths !== undefined && model.logProofPaths.length > 1) {
    // A night that ran in several legs: name every one of its log files, in time order.
    lines.push(`- Chart source: ${model.logProofPaths.map(logSourceText).join(", ")}`);
  } else if (model.logProofPath !== null) {
    lines.push(`- Chart source: ${logSourceText(model.logProofPath)}`);
  }
  return lines.join("\n");
}

function renderVitalsSection(rows: readonly VitalsRow[]): string {
  const lines = ["## Vitals before and after", "", "| Vital | Before | After | Change |", "| --- | --- | --- | --- |"];
  for (const row of rows) {
    const before = linkedValue(row.before, row.proofUrl);
    const after = linkedValue(row.after, row.proofUrl);
    lines.push(`| ${escapeMarkdown(row.label)} | ${before} | ${after} | ${arrowText(row.arrow)} |`);
  }
  return lines.join("\n");
}

/** One table cell: the value, linked to its proof when the proof is known. */
function linkedValue(value: string | null, proofUrl: string | null): string {
  if (value === null) {
    return "unknown";
  }
  const text = escapeMarkdown(value);
  const relativeProofUrl = toRelativeLink(proofUrl);
  return relativeProofUrl === null ? text : `[${text}](${relativeProofUrl})`;
}

function arrowText(arrow: VitalsRow["arrow"]): string {
  switch (arrow) {
    case "up":
      return "up ↑";
    case "down":
      return "down ↓";
    case "flat":
      return "flat →";
    default:
      return "not re-measured";
  }
}

function renderTimelineSection(model: MorningModel): string {
  return ["## Timeline", "", "```text", model.timeline, "```"].join("\n");
}

function renderTreatmentSection(treatments: readonly TreatmentEntry[]): string {
  const lines = ["## Treatment log"];
  if (treatments.length === 0) {
    lines.push("- No jobs merged tonight.");
    return lines.join("\n");
  }
  for (const treatment of treatments) {
    const title = treatment.title === "" ? treatment.jobId : `${treatment.jobId} ${treatment.title}`;
    const titled = treatment.partial === undefined ? title : `${title} (${treatment.partial})`;
    const parts = [`- ${escapeMarkdown(titled)}:`];
    parts.push(
      treatment.commitSha === null
        ? "no commit recorded"
        : `merged in commit [${shortSha(treatment.commitSha)}](${treatment.commitLink ?? ""})`,
    );
    parts.push(
      treatment.sessionId === null
        ? "no Tirion session recorded"
        : `Tirion session [${escapeMarkdown(treatment.sessionId)}](${treatment.sessionLink ?? ""})`,
    );
    parts.push(
      treatment.gateStatus === null
        ? "no gate result recorded"
        : `gate [${escapeMarkdown(treatment.gateStatus)}](${treatment.gateLink ?? ""})`,
    );
    if (treatment.gateConditions.length > 0) {
      lines.push(renderConditionsTable(treatment.gateConditions));
    }
    parts.push(
      treatment.traceIds.length === 0
        ? "traces none"
        : `traces ${treatment.traceIds.map((traceId) => escapeMarkdown(traceId)).join(", ")}`,
    );
    lines.push(parts.join(" "));
  }
  return lines.join("\n");
}

function renderConditionsTable(conditions: readonly GateCondition[]): string {
  const lines = ["", "| Metric | Status | Actual Value | Error Threshold |", "| --- | --- | --- | --- |"];
  for (const condition of conditions) {
    const metric = condition.metricName ?? condition.metricKey ?? "unknown";
    const status = condition.status ?? "";
    const actual = condition.actualValue ?? "";
    const threshold = condition.errorThreshold ?? "";
    lines.push(`| ${escapeMarkdown(metric)} | ${escapeMarkdown(status)} | ${escapeMarkdown(actual)} | ${escapeMarkdown(threshold)} |`);
  }
  return lines.join("\n");
}

function renderComplicationsSection(complications: readonly Complication[]): string {
  const lines = ["## Complications"];
  if (complications.length === 0) {
    lines.push("- None. The night ran clean.");
    return lines.join("\n");
  }
  for (const complication of complications) {
    lines.push(`- ${escapeMarkdown(complication.kind)}: ${escapeMarkdown(complication.text)}`);
  }
  return lines.join("\n");
}

function renderFailuresSection(failures: readonly string[]): string {
  const lines = ["## What failed"];
  for (const failure of failures) {
    lines.push(`- ${escapeMarkdown(failure)}`);
  }
  return lines.join("\n");
}

function renderDoctorSection(doctor: readonly string[]): string {
  const lines = ["## Needs a doctor"];
  if (doctor.length === 0) {
    lines.push("- Nothing. Every merged job passed the gate, and no job is waiting on a human.");
    return lines.join("\n");
  }
  for (const item of doctor) {
    lines.push(`- ${escapeMarkdown(item)}`);
  }
  return lines.join("\n");
}

function renderNoSafeFixSection(
  noSafeFix: readonly NoSafeFixEntry[],
  jobNoSafeFix: readonly JobNoSafeFixEntry[],
): string {
  const lines = ["## No safe fix"];
  if (noSafeFix.length === 0 && jobNoSafeFix.length === 0) {
    lines.push("- None. Every critical and high advisory has a planned fix job.");
    return lines.join("\n");
  }
  for (const entry of noSafeFix) {
    lines.push(`- ${escapeMarkdown(entry.name)} (${escapeMarkdown(entry.severity)}): ${escapeMarkdown(entry.reason)}`);
  }
  // Jobs the Surgeon refused as unsafe, after the planner's entries: honest
  // refusals, listed but never failures.
  for (const entry of jobNoSafeFix) {
    lines.push(`- ${escapeMarkdown(noSafeFixJobLabel(entry))}: ${escapeMarkdown(entry.reason)}`);
  }
  return lines.join("\n");
}

function renderSkippedNoSafeFixSection(skippedNoSafeFix: readonly SkippedNoSafeFixEntry[]): string {
  const lines = ["## Left alone (low or moderate, no safe fix)"];
  if (skippedNoSafeFix.length === 0) {
    return "";
  }
  for (const entry of skippedNoSafeFix) {
    lines.push(`- ${escapeMarkdown(entry.name)} (${escapeMarkdown(entry.severity)}): ${escapeMarkdown(entry.reason)}`);
  }
  return lines.join("\n");
}

function renderKnownNoSafeFixSection(entries: readonly KnownNoSafeFixEntry[]): string {
  if (entries.length === 0) {
    return "";
  }
  const lines = ["## Known, no safe fix"];
  for (const entry of entries) {
    lines.push(
      `- ${escapeMarkdown(entry.file)} (${escapeMarkdown(entry.rule)}): ${escapeMarkdown(entry.reason)} (night ${escapeMarkdown(entry.nightId)})`,
    );
  }
  return lines.join("\n");
}

/** Converts a local file path to a relative link for the report location.
 * The report is written to reports/<run_id>/morning-<date>.md, so local paths
 * need to go up two levels (../../) to reach the repository root.
 * Web URLs (http://, https://, git@) are returned unchanged. */
export function toRelativeLink(filePath: string | null): string | null {
  if (filePath === null) {
    return null;
  }
  // Web URLs stay as they are
  if (filePath.startsWith("http://") || filePath.startsWith("https://") || filePath.startsWith("git@")) {
    return filePath;
  }
  // Absolute paths: make relative to cwd, use forward slashes
  if (filePath.startsWith("/") || (filePath.length >= 2 && filePath[1] === ":")) {
    const relative = path.relative(process.cwd(), filePath).split(path.sep).join("/");
    if (relative.startsWith("..")) {
      return null; // outside the repo
    }
    return `../../${relative}`;
  }
  // Relative paths get the ../../ prefix
  return `../../${filePath}`;
}

/** One log file's proof text: its file name, as a link when the report can reach it. */
function logSourceText(filePath: string): string {
  const relative = toRelativeLink(filePath);
  const fileName = path.basename(filePath);
  return relative !== null ? `[${fileName}](${relative})` : fileName;
}

function linkTarget(path: string | null): string {
  return toRelativeLink(path) ?? "";
}

function shortSha(sha: string): string {
  return sha.length > 10 ? sha.slice(0, 10) : sha;
}

/**
 * Escapes the characters that would break Markdown structure in a label or a
 * value (link text brackets, emphasis markers are left readable).
 */
function escapeMarkdown(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/[[\]]/g, "\\$&");
}
