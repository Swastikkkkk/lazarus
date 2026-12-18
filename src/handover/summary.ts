/**
 * Plain-language morning summary for Discord and email.
 *
 * Builds a short, jargon-free text from the MorningModel.
 */

import type { MorningModel } from "../nurse/chart.js";
import type { VitalsRow } from "../nurse/vitals.js";
import type { DiscordMessage } from "./discord.js";

/** Options for building the plain summary. */
export interface BuildSummaryOptions {
  /** Optional nurse headline to prepend. */
  nurseHeadline?: string;
  /** Full report URL. */
  reportUrl?: string;
  /** Repository URL. */
  repoUrl?: string;
  /** Workflow run URL. */
  runUrl?: string;
}

/** Map from vitals labels to plain-language labels. */
const VITALS_LABEL_MAP: Record<string, string> = {
  "npm audit findings": "known security warnings in its packages",
  "Outdated dependencies": "packages behind their latest version",
  Vulnerabilities: "security issues found by SonarQube",
  "Sonar bugs": "bugs found by SonarQube",
  "Code smells": "code quality warnings",
  "Security hotspots": "security spots to review",
  "Line coverage": "share of code checked by tests",
  "Tests passing": "tests passing",
  Build: "build",
};

/** Determines if a change is "better" for a given label and arrow. */
function isBetter(label: string, arrow: VitalsRow["arrow"]): boolean {
  // Fewer warnings, bugs, smells, hotspots, outdated, vulnerabilities is better (down)
  // More tests passing or coverage is better (up)
  // Build: passing is better (up from failing to passing)
  const betterDown = [
    "npm audit findings",
    "Outdated dependencies",
    "Vulnerabilities",
    "Sonar bugs",
    "Code smells",
    "Security hotspots",
  ];
  const betterUp = ["Tests passing", "Line coverage", "Build"];

  if (betterDown.includes(label)) {
    return arrow === "down";
  }
  if (betterUp.includes(label)) {
    return arrow === "up";
  }
  return false;
}

/** Formats a vitals row for the "What changed" section. */
function formatVitalsChange(row: VitalsRow): string | null {
  if (row.before === null || row.after === null || row.before === row.after) {
    return null;
  }
  const plainLabel = VITALS_LABEL_MAP[row.label] ?? row.label;
  const direction = isBetter(row.label, row.arrow) ? " (better)" : " (worse)";
  return `${plainLabel}: ${row.before} to ${row.after}${direction}`;
}

/** Builds the plain text summary. */
export function buildPlainSummary(
  model: MorningModel,
  options: BuildSummaryOptions = {},
): { subject: string; text: string } {
  const { nurseHeadline, reportUrl, repoUrl, runUrl } = options;
  const lines: string[] = [];

  // Nurse headline first, if given
  if (nurseHeadline) {
    lines.push(nurseHeadline);
  }

  // Context: always first
  const hoursPart = model.hoursOnShift !== null ? ` for ${model.hoursOnShift.toFixed(1)} hours` : "";
  lines.push(
    `Lazarus is a night crew of AI agents that looks after an abandoned open-source library while you sleep. Last night it worked on ${model.patientName}${hoursPart}.`,
  );

  // What changed
  lines.push("");
  lines.push("What changed:");
  const changedRows = model.vitalsRows
    .map(formatVitalsChange)
    .filter((line): line is string => line !== null);
  if (changedRows.length === 0) {
    lines.push("No measurable change.");
  } else {
    lines.push(...changedRows);
  }

  // Fixed
  lines.push("");
  lines.push("Fixed:");
  if (model.treatments.length === 0) {
    lines.push("No fixes were merged.");
  } else {
    const fixCount = model.treatments.length;
    const fixWord = fixCount === 1 ? "fix" : "fixes";
    lines.push(`${fixCount} ${fixWord} were merged after passing the tests and the SonarQube quality gate:`);
    const displayed = model.treatments.slice(0, 8);
    for (const treatment of displayed) {
      lines.push(`- ${treatment.title}`);
    }
    if (model.treatments.length > 8) {
      lines.push(`and ${model.treatments.length - 8} more`);
    }
  }

  // What went wrong
  lines.push("");
  lines.push("What went wrong:");
  const complicationLines: string[] = [];
  for (const complication of model.complications.slice(0, 5)) {
    const jobPrefix = complication.job ? `${complication.job}: ` : "";
    complicationLines.push(`- ${jobPrefix}${complication.text}`);
  }
  for (const failure of model.failures.slice(0, Math.max(0, 5 - complicationLines.length))) {
    complicationLines.push(`- ${failure}`);
  }
  if (complicationLines.length === 0) {
    lines.push("Nothing went wrong.");
  } else {
    lines.push(...complicationLines);
  }

  // Needs you
  lines.push("");
  lines.push("Needs you:");
  if (model.doctor.length === 0) {
    lines.push("Nothing needs you.");
  } else {
    lines.push(...model.doctor.map((item) => `- ${item}`));
  }

  // Links
  const links: string[] = [];
  if (reportUrl) links.push(`Full report: ${reportUrl}`);
  if (runUrl) links.push(`Run log: ${runUrl}`);
  if (repoUrl) links.push(`Repo: ${repoUrl}`);
  if (links.length > 0) {
    lines.push("");
    lines.push(...links);
  }

  const text = lines.join("\n");

  // Subject line
  const fixCount = model.treatments.length;
  const fixWord = fixCount === 1 ? "1 fix" : `${fixCount} fixes`;
  const subject = `Lazarus night report: ${fixWord} merged on ${model.patientName}`;

  return { subject, text };
}

/** Builds a Discord message from the plain summary. */
export function summaryDiscordMessage(summary: { subject: string; text: string }): DiscordMessage {
  // Cut to 1990 characters at a line break
  let content = summary.text;
  if (content.length > 1990) {
    const cutoff = content.lastIndexOf("\n", 1990);
    if (cutoff > 0) {
      content = content.slice(0, cutoff);
    } else {
      content = content.slice(0, 1990);
    }
  }
  return { content, embeds: [] };
}
