/**
 * The morning chart as one HTML page.
 *
 * A hospital patient chart for the repo: a header block with the patient's
 * name and admission details, the ICU monitor at the top of the page, a
 * vitals table with before/after columns and arrows, the timeline, the
 * treatment log and the complications. The page loads Poppins and GSAP from
 * CDNs and carries one fixed inline script that animates the monitor's trace
 * and tiles; nothing is hidden in CSS, so the page is complete without
 * JavaScript. Inline CSS beyond those — and a neutral palette (no red, no
 * gradients, no emoji). Every dynamic string goes through escapeHtml, so a
 * job title like "<script>" renders as text.
 */

import type { Complication, MorningModel, TreatmentEntry, NoSafeFixEntry, SkippedNoSafeFixEntry, JobNoSafeFixEntry } from "./chart.js";
import { formatDurationSeconds, noSafeFixJobLabel } from "./chart.js";
import type { NoSafeFixEntry as KnownNoSafeFixEntry } from "../memory/no-safe-fix.js";
import type { VitalsRow } from "./vitals.js";
import type { GateCondition } from "../agents/gate.js";
import type { NurseNote } from "./nurse-agent.js";
import { toRelativeLink } from "./markdown.js";
import type { MonitorModel } from "./monitor.js";
import { monitorSvg, monitorTiles } from "./monitor-svg.js";

/** Renders the whole patient chart as one HTML document. */
export function renderChartHtml(
  model: MorningModel,
  nurseNote?: NurseNote,
  nursePath?: string,
  nurseReason?: string,
): string {
  const nurseSection = nurseNote ? renderNurseSection(nurseNote, nursePath, nurseReason) : "";
  const monitorSection = model.monitor === undefined ? "" : renderMonitorSection(model.monitor);
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<link rel="preconnect" href="https://fonts.googleapis.com">',
    '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600&display=swap">',
    `<title>Lazarus chart: ${escapeHtml(model.patientName)}</title>`,
    `<style>${chartCss()}</style>`,
    "</head>",
    "<body>",
    '<main class="chart">',
    renderHeader(model),
    monitorSection,
    nurseSection,
    renderVitals(model.vitalsRows),
    renderSection("Timeline", `<pre class="timeline">${escapeHtml(model.timeline)}</pre>`),
    renderTreatments(model.treatments),
    renderComplications(model.complications),
    renderNoSafeFix(model.noSafeFix, model.jobNoSafeFix ?? []),
    renderSkippedNoSafeFix(model.skippedNoSafeFix),
    renderKnownNoSafeFix(model.knownNoSafeFix),
    "</main>",
    monitorScripts(),
    "</body>",
    "</html>",
    "",
  ].join("\n");
}

/** The ICU monitor section: the heartbeat trace and the at-a-glance tiles. */
function renderMonitorSection(monitor: MonitorModel): string {
  return [
    '<section class="monitor">',
    "<h2>Patient monitor</h2>",
    monitorSvg(monitor),
    monitorTiles(monitor),
    "</section>",
  ].join("\n");
}

/**
 * The page's two script tags: GSAP from a CDN, then one fixed inline script
 * that draws the monitor's trace and fades in its labels and tiles. No
 * night data goes into it; without JavaScript the page is still complete.
 */
function monitorScripts(): string {
  return [
    '<script defer src="https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js"></script>',
    "<script>",
    'window.addEventListener("DOMContentLoaded", function () {',
    "  if (!window.gsap) {",
    "    return;",
    "  }",
    '  var trace = document.querySelector(".monitor .trace");',
    "  if (trace) {",
    "    var length = trace.getTotalLength();",
    "    trace.style.strokeDasharray = String(length);",
    "    trace.style.strokeDashoffset = String(length);",
    '    window.gsap.to(trace, { strokeDashoffset: 0, duration: 3.5, ease: "none" });',
    "  }",
    '  window.gsap.from(".monitor .beat-label", { opacity: 0, duration: 0.6, stagger: 0.05 });',
    '  window.gsap.from(".monitor .tile", { y: 12, opacity: 0, duration: 0.5, stagger: 0.06 });',
    "});",
    "</script>",
  ].join("\n");
}

function renderHeader(model: MorningModel): string {
  const admitted = model.admittedAt ?? "unknown";
  const discharged =
    model.dischargedAt === null ? "still on shift (no night.finished in the log)" : model.dischargedAt;
  const hours =
    model.hoursOnShift === null
      ? "unknown"
      : linked(model.hoursOnShift, model.logProofPath);
  const restarts = linked(model.restarts, model.logProofPath);
  const rows: Array<[string, string]> = [
    ["Admitted", admitted],
    ["Discharged", discharged],
    ["Hours on shift", hours],
    ["Restarts survived", restarts],
  ];
  // Only a night whose restarts stated their gaps gets the line: no stated gap,
  // no line, so reports of nights without restarts stay exactly as they were.
  if (typeof model.restartsDownSeconds === "number") {
    rows.push([
      "Time down between restarts",
      linked(formatDurationSeconds(model.restartsDownSeconds), model.logProofPath),
    ]);
  }
  rows.push([
    "Planner",
    `trace ${escapeHtml(model.planner.traceId ?? "none")}, path ${escapeHtml(model.planner.path ?? "unknown")}`,
  ]);
  if (model.logProofPaths !== undefined && model.logProofPaths.length > 1) {
    // A night that ran in several legs: name every one of its log files, in time order.
    rows.push(["Chart source", model.logProofPaths.map(logSourceHtml).join(", ")]);
  } else if (model.logProofPath !== null) {
    rows.push(["Chart source", logSourceHtml(model.logProofPath)]);
  }
  const detail = rows
    .map(([label, value]) => `<div class="fact"><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`)
    .join("");
  return [
    '<header class="patient">',
    '<p class="ward">Lazarus night crew &middot; patient chart</p>',
    `<h1>${escapeHtml(model.patientName)}</h1>`,
    `<dl class="admission">${detail}</dl>`,
    "</header>",
  ].join("\n");
}

function renderNurseSection(note: NurseNote, nursePath?: string, nurseReason?: string): string {
  const attribution = nursePath === "agent" ? "(written by the model)" : `(written without the model: ${nurseReason ?? "unknown reason"})`;
  const items: string[] = [];
  items.push(`<h2>Nurse's note</h2>`);
  items.push(`<p class="attribution">${escapeHtml(attribution)}</p>`);
  items.push(`<p><strong>Headline:</strong> ${escapeHtml(note.headline)}</p>`);
  if (note.notes.length > 0) {
    items.push("<strong>Notes:</strong>");
    items.push("<ul>");
    for (const n of note.notes) {
      items.push(`<li>${escapeHtml(n)}</li>`);
    }
    items.push("</ul>");
  }
  if (note.nextNight.length > 0) {
    items.push("<strong>Next night:</strong>");
    items.push("<ul>");
    for (const n of note.nextNight) {
      items.push(`<li>${escapeHtml(n)}</li>`);
    }
    items.push("</ul>");
  }
  return renderSection("Nurse's note", items.join("\n"));
}

function renderVitals(rows: readonly VitalsRow[]): string {
  const body = rows
    .map((row) => {
      const before = linked(escapeHtml(row.before ?? "unknown"), row.proofUrl);
      const after = linked(escapeHtml(row.after ?? "unknown"), row.proofUrl);
      return (
        `<tr><th scope="row">${escapeHtml(row.label)}</th>` +
        `<td>${before}</td><td>${after}</td><td>${arrowHtml(row.arrow)}</td></tr>`
      );
    })
    .join("\n");
  return renderSection(
    "Vitals before and after",
    [
      '<table class="vitals">',
      "<thead><tr><th>Vital</th><th>Before</th><th>After</th><th>Change</th></tr></thead>",
      `<tbody>${body}</tbody>`,
      "</table>",
    ].join("\n"),
  );
}

function arrowHtml(arrow: VitalsRow["arrow"]): string {
  switch (arrow) {
    case "up":
      return '<span class="arrow">↑</span>';
    case "down":
      return '<span class="arrow">↓</span>';
    case "flat":
      return '<span class="arrow">→</span>';
    default:
      return '<span class="arrow">–</span>';
  }
}

function renderTreatments(treatments: readonly TreatmentEntry[]): string {
  const items = treatments.map((treatment) => {
    const title = treatment.title === "" ? treatment.jobId : `${treatment.jobId} ${treatment.title}`;
    const titled = treatment.partial === undefined ? title : `${title} (${treatment.partial})`;
    const commit =
      treatment.commitSha === null
        ? "no commit recorded"
        : `merged in commit ${anchor(shortSha(treatment.commitSha), treatment.commitLink)}` +
          ` <span class="commit-message">${escapeHtml(treatment.commitMessage)}</span>`;
    const session =
      treatment.sessionId === null
        ? "no Tirion session recorded"
        : `Tirion session ${anchor(escapeHtml(treatment.sessionId), treatment.sessionLink)}`;
    const gate =
      treatment.gateStatus === null
        ? "no gate result recorded"
        : `gate ${anchor(escapeHtml(treatment.gateStatus), treatment.gateLink)}`;
    const traces =
      treatment.traceIds.length === 0
        ? "traces none"
        : `traces ${treatment.traceIds.map((traceId) => escapeHtml(traceId)).join(", ")}`;
    const conditionsHtml = treatment.gateConditions.length > 0
      ? renderConditionsTableHtml(treatment.gateConditions)
      : "";
    return `<li><span class="treatment-title">${escapeHtml(titled)}</span> &mdash; ${commit} &middot; ${session} &middot; ${gate} &middot; ${traces}${conditionsHtml}</li>`;
  });
  const list =
    items.length === 0 ? "<li>No jobs merged tonight.</li>" : `<ul>${items.join("\n")}</ul>`;
  return renderSection("Treatment log", list);
}

function renderConditionsTableHtml(conditions: readonly GateCondition[]): string {
  const rows = conditions
    .map((condition) => {
      const metric = condition.metricName ?? condition.metricKey ?? "unknown";
      const status = condition.status ?? "";
      const actual = condition.actualValue ?? "";
      const threshold = condition.errorThreshold ?? "";
      return `<tr><td>${escapeHtml(metric)}</td><td>${escapeHtml(status)}</td><td>${escapeHtml(actual)}</td><td>${escapeHtml(threshold)}</td></tr>`;
    })
    .join("");
  return `
<table class="conditions">
<thead><tr><th>Metric</th><th>Status</th><th>Actual Value</th><th>Error Threshold</th></tr></thead>
<tbody>${rows}</tbody>
</table>`;
}

function renderComplications(complications: readonly Complication[]): string {
  const items = complications.map(
    (complication) =>
      `<li><span class="kind">${escapeHtml(complication.kind)}</span> ${escapeHtml(complication.text)}</li>`,
  );
  const list =
    items.length === 0 ? "<li>None. The night ran clean.</li>" : `<ul>${items.join("\n")}</ul>`;
  return renderSection("Complications", list);
}

function renderNoSafeFix(
  noSafeFix: readonly NoSafeFixEntry[],
  jobNoSafeFix: readonly JobNoSafeFixEntry[],
): string {
  const items = noSafeFix.map(
    (entry) => `<li><strong>${escapeHtml(entry.name)}</strong> (${escapeHtml(entry.severity)}): ${escapeHtml(entry.reason)}</li>`,
  );
  // Jobs the Surgeon refused as unsafe, after the planner's entries: honest
  // refusals, listed but never failures.
  for (const entry of jobNoSafeFix) {
    items.push(`<li><strong>${escapeHtml(noSafeFixJobLabel(entry))}</strong>: ${escapeHtml(entry.reason)}</li>`);
  }
  if (items.length === 0) {
    return renderSection("No safe fix", "<p>None. Every critical and high advisory has a planned fix job.</p>");
  }
  return renderSection("No safe fix", `<ul>${items.join("\n")}</ul>`);
}

function renderSkippedNoSafeFix(skippedNoSafeFix: readonly SkippedNoSafeFixEntry[]): string {
  if (skippedNoSafeFix.length === 0) {
    return "";
  }
  const items = skippedNoSafeFix.map(
    (entry) => `<li><strong>${escapeHtml(entry.name)}</strong> (${escapeHtml(entry.severity)}): ${escapeHtml(entry.reason)}</li>`,
  );
  return renderSection("Left alone (low or moderate, no safe fix)", `<ul>${items.join("\n")}</ul>`);
}

function renderKnownNoSafeFix(entries: readonly KnownNoSafeFixEntry[]): string {
  if (entries.length === 0) {
    return "";
  }
  const items = entries.map(
    (entry) =>
      `<li><strong>${escapeHtml(entry.file)}</strong> (${escapeHtml(entry.rule)}): ${escapeHtml(entry.reason)} (night ${escapeHtml(entry.nightId)})</li>`,
  );
  return renderSection("Known, no safe fix", `<ul>${items.join("\n")}</ul>`);
}

function renderSection(title: string, body: string): string {
  return `<section class="block"><h2>${escapeHtml(title)}</h2>${body}</section>`;
}



/** One log file's proof HTML: its file name, as a link when the report can reach it. */
function logSourceHtml(filePath: string): string {
  const relative = toRelativeLink(filePath);
  const fileName = filePath.split(/[\\/]/).pop() ?? filePath;
  return relative !== null
    ? `<a href="${escapeAttribute(relative)}">${escapeHtml(fileName)}</a>`
    : escapeHtml(fileName);
}

/** The value as a link when a proof exists, otherwise as plain text. */
function linked(value: string | number, proofUrl: string | null): string {
  const text = escapeHtml(String(value));
  const relativeProofUrl = toRelativeLink(proofUrl);
  return relativeProofUrl === null ? text : `<a href="${escapeAttribute(relativeProofUrl)}">${text}</a>`;
}

function anchor(text: string, url: string | null): string {
  const relativeUrl = toRelativeLink(url);
  return relativeUrl === null ? `<span>${text}</span>` : `<a href="${escapeAttribute(relativeUrl)}">${text}</a>`;
}

function shortSha(sha: string): string {
  return sha.length > 10 ? sha.slice(0, 10) : sha;
}

/**
 * Escapes text for HTML bodies: a job title or commit message containing
 * <script> comes out as literal text, never as a running tag.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escapes a value that goes inside an href attribute. */
function escapeAttribute(url: string): string {
  return escapeHtml(url).replace(/`/g, "&#96;");
}

/** The chart's stylesheet: neutral palette, system font stack, print-friendly. */
function chartCss(): string {
  return `
:root {
  --bg: #f5f6f4;
  --panel: #ffffff;
  --ink: #2b2f33;
  --muted: #6b7280;
  --line: #d4d7db;
  --accent: #3d5a52;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", Poppins, "Segoe UI", sans-serif;
  font-size: 15px;
  line-height: 1.55;
}
.chart {
  max-width: 880px;
  margin: 24px auto 48px;
  padding: 0 16px;
}
.patient, .block {
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 18px 22px;
  margin-bottom: 18px;
}
.ward {
  margin: 0 0 4px;
  color: var(--muted);
  font-size: 12px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.attribution {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12px;
  font-style: italic;
}
h1 { margin: 0 0 12px; font-size: 24px; font-weight: 600; }
h2 {
  margin: 0 0 12px;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--accent);
  border-bottom: 1px solid var(--line);
  padding-bottom: 6px;
}
.admission { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 24px; }
.fact dt { color: var(--muted); font-size: 12px; }
.fact dd { margin: 0; font-size: 14px; overflow-wrap: anywhere; }
table.vitals { width: 100%; border-collapse: collapse; }
table.vitals th, table.vitals td { border: 1px solid var(--line); padding: 7px 10px; text-align: left; font-size: 14px; }
table.vitals thead th { background: #eef0ee; font-weight: 600; }
table.vitals tbody th { font-weight: 500; }
.arrow { display: inline-block; min-width: 1.2em; color: var(--muted); }
pre.timeline {
  margin: 0;
  padding: 12px 14px;
  background: #f2f3f1;
  border: 1px solid var(--line);
  border-radius: 6px;
  overflow-x: auto;
  font-family: ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.5;
}
.block ul { margin: 0; padding-left: 20px; }
.block li { margin-bottom: 6px; overflow-wrap: anywhere; }
.kind {
  display: inline-block;
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0 6px;
  margin-right: 6px;
  font-size: 12px;
  color: var(--muted);
}
.treatment-title { font-weight: 600; }
.commit-message { color: var(--muted); font-size: 13px; }
.monitor {
  background: #0d0f10;
  color: #e6e8e6;
  border: 1px solid #23272a;
  border-radius: 12px;
  padding: 20px;
}
.monitor h2 {
  color: #9aa0a6;
  border-bottom: none;
}
.monitor-tiles {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
}
@media (max-width: 700px) {
  .monitor-tiles { grid-template-columns: repeat(2, 1fr); }
}
.tile {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border: 1px solid #23272a;
  border-radius: 10px;
  padding: 12px;
}
.tile-label { display: block; font-size: 12px; color: #9aa0a6; }
.tile-value { display: block; font-size: 26px; font-weight: 600; line-height: 1.1; }
.tile-change { display: block; font-size: 12px; color: #9aa0a6; }
.tile-trend { display: block; font-size: 12px; font-weight: 500; }
.tile-trend-better { color: #8fd6a6; }
.tile-trend-worse { color: #d6c38f; }
table.conditions { width: 100%; border-collapse: collapse; margin-top: 8px; margin-bottom: 8px; font-size: 13px; }
table.conditions th, table.conditions td { border: 1px solid var(--line); padding: 5px 8px; text-align: left; }
table.conditions thead th { background: #eef0ee; font-weight: 600; }
a { color: var(--accent); }
code {
  font-family: ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace;
  font-size: 13px;
  background: #f2f3f1;
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 0 4px;
}
@media print {
  body { background: #ffffff; }
  .patient, .block { border-color: #c8ccd0; }
}
`.trim();
}
