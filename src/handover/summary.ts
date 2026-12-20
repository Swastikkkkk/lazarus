/**
 * Plain-language morning summary for Discord and email.
 *
 * Builds a short, jargon-free text from the MorningModel.
 */

import type { Complication, MorningModel, NoSafeFixEntry } from "../nurse/chart.js";
import { noSafeFixJobLabel } from "../nurse/chart.js";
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

/** One Discord message fits 2000 characters; the plain summary stays under 1800 so it always fits one. */
const MAX_SUMMARY_CHARS = 1800;

/** The longest job title "What went wrong" shows, ellipsis included. */
const MAX_TITLE_CHARS = 60;

/** How many entries each open list shows at full size. */
interface SummaryLimits {
  fixes: number;
  wrong: number;
  doctor: number;
}

const FULL_LIMITS: SummaryLimits = { fixes: 8, wrong: 5, doctor: 6 };

/** Tighter limits, tried in order while the summary runs over the character budget. */
const TRIM_LIMITS: readonly SummaryLimits[] = [
  { fixes: 4, wrong: 4, doctor: 4 },
  { fixes: 2, wrong: 2, doctor: 2 },
  { fixes: 1, wrong: 1, doctor: 1 },
];

/**
 * Which complication kind is the clearest reason for a job: the final outcome
 * first, then the rejection that explains it, then the crash behind it.
 */
const REASON_RANK: Record<Complication["kind"], number> = {
  "needs a human": 4,
  "rejected fix": 3,
  crash: 2,
  skipped: 1,
};

/** One job's trouble, merged from its complications and its failure line. */
interface JobTrouble {
  job: string;
  title?: string;
  rank: number;
  kind: Complication["kind"];
  text: string;
}

/** Splits a "J01 (Upgrade karma) failed: reason." line into its job id, title and reason. */
const FAILURE_LINE = /^(\S+?)(?: \((.+)\))? failed: (.+)$/;

/** Turns the log's jargon into words a morning reader knows. */
function plainReason(text: string): string {
  return text.replace(/Tirion exited with code \d+/g, "Tirion stopped before finishing the change");
}

/** Drops the job id the complication texts repeat, so one line shows it once. */
function stripJobPrefix(text: string, job: string): string {
  if (text.startsWith(`${job}: `)) {
    return text.slice(job.length + 2);
  }
  if (text.startsWith(`${job} was `)) {
    return text.slice(job.length + 5);
  }
  if (text.startsWith(`${job} `)) {
    return text.slice(job.length + 1);
  }
  return text;
}

/** Drops every job id from a failure sentence; the line itself already carries the id. */
function stripJobMentions(text: string, job: string): string {
  return text.replaceAll(`${job}: `, "").replaceAll(`${job} was `, "");
}

/** Shortens a job title to about 60 characters, ellipsis included. */
function shortenTitle(title: string): string {
  return title.length <= MAX_TITLE_CHARS ? title : `${title.slice(0, MAX_TITLE_CHARS - 3).trimEnd()}...`;
}

/** A time skip reads as "skipped: ..." exactly once, whichever shape the model stored. */
function skippedLabel(kind: Complication["kind"], text: string): string {
  return kind === "skipped" && !text.startsWith("skipped") ? `skipped: ${text}` : text;
}

/** Formats a skipped job for the "Not started for lack of time" section. */
function formatSkippedJob(job: string, title?: string): string {
  return title ? `${job} (${shortenTitle(title)})` : job;
}

/**
 * "What went wrong", one line per job: complications and failures merged by
 * job id, the clearest reason kept once, the job id and its (shortened) title
 * shown once. Night-level problems stay their own lines, first.
 * Skipped jobs are excluded from this section (they get their own section).
 */
function buildWrongLines(model: MorningModel): string[] {
  const jobs = new Map<string, JobTrouble>();
  const nightLines: string[] = [];
  const seenNightLines = new Set<string>();

  const addNightLine = (kind: Complication["kind"], text: string): void => {
    const line = plainReason(skippedLabel(kind, text));
    const key = line.replace(/\.$/, "");
    if (seenNightLines.has(key)) {
      return;
    }
    seenNightLines.add(key);
    nightLines.push(`- ${line}`);
  };

  for (const complication of model.complications) {
    // Skip "skipped" complications - they get their own section (both job-level and night-level)
    if (complication.kind === "skipped") {
      continue;
    }
    if (complication.job === undefined) {
      addNightLine(complication.kind, complication.text);
      continue;
    }
    const existing = jobs.get(complication.job);
    if (existing === undefined) {
      jobs.set(complication.job, {
        job: complication.job,
        title: complication.title,
        rank: REASON_RANK[complication.kind],
        kind: complication.kind,
        text: complication.text,
      });
      continue;
    }
    if (existing.title === undefined && complication.title !== undefined) {
      existing.title = complication.title;
    }
    if (REASON_RANK[complication.kind] > existing.rank) {
      existing.rank = REASON_RANK[complication.kind];
      existing.kind = complication.kind;
      existing.text = complication.text;
    }
  }

  for (const failure of model.failures) {
    if (failure === "Nothing failed.") {
      continue;
    }
    const match = FAILURE_LINE.exec(failure);
    if (match === null) {
      // A plain sentence with no job id, like a crash without one.
      addNightLine("crash", failure);
      continue;
    }
    const [, job, title, reason] = match;
    const existing = jobs.get(job);
    if (existing !== undefined) {
      if (existing.title === undefined && title !== undefined) {
        existing.title = title;
      }
      continue;
    }
    jobs.set(job, {
      job,
      title,
      rank: REASON_RANK.crash,
      kind: "crash",
      text: stripJobMentions(reason, job),
    });
  }

  const lines = [...nightLines];
  for (const trouble of jobs.values()) {
    const reason = plainReason(skippedLabel(trouble.kind, stripJobPrefix(trouble.text, trouble.job)));
    const label =
      trouble.title === undefined || trouble.title === ""
        ? trouble.job
        : `${trouble.job} (${shortenTitle(trouble.title)})`;
    lines.push(`- ${label}: ${reason}`);
  }
  return lines;
}

/**
 * Builds the "Not started for lack of time" lines for skipped jobs.
 */
function buildSkippedLines(model: MorningModel): string[] {
  const skipped: Array<{ job: string; title?: string }> = [];
  const nightSkipped: string[] = [];
  for (const complication of model.complications) {
    if (complication.kind === "skipped") {
      if (complication.job !== undefined) {
        skipped.push({ job: complication.job, title: complication.title });
      } else {
        // Night-level skip
        nightSkipped.push(complication.text);
      }
    }
  }
  const lines = skipped.map((s) => `- Not started for lack of time: ${formatSkippedJob(s.job, s.title)}`);
  for (const text of nightSkipped) {
    lines.push(`- Not started for lack of time: ${skippedLabel("skipped", text)}`);
  }
  return lines;
}

/** Renders the plain text summary with the given list limits. */
function renderSummary(model: MorningModel, options: BuildSummaryOptions, limits: SummaryLimits): string {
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
  const hasAfterVitals = model.vitalsRows.some((row) => row.after !== null);
  if (changedRows.length === 0) {
    if (hasAfterVitals) {
      lines.push("No measurable change.");
    } else {
      lines.push("Not re-measured this night.");
    }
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
    const displayed = model.treatments.slice(0, limits.fixes);
    for (const treatment of displayed) {
      lines.push(`- ${treatment.title}`);
    }
    if (fixCount > displayed.length) {
      lines.push(`and ${fixCount - displayed.length} more`);
    }
  }

  // What went wrong
  lines.push("");
  lines.push("What went wrong:");
  const wrongLines = buildWrongLines(model);
  if (wrongLines.length === 0) {
    lines.push("Nothing went wrong.");
  } else {
    const shown = wrongLines.slice(0, limits.wrong);
    lines.push(...shown);
    if (wrongLines.length > shown.length) {
      lines.push(`and ${wrongLines.length - shown.length} more`);
    }
  }

  // Not started for lack of time (skipped jobs)
  const skippedLines = buildSkippedLines(model);
  if (skippedLines.length > 0) {
    lines.push("");
    lines.push("Not started for lack of time:");
    lines.push(...skippedLines);
  }

  // Needs you
  lines.push("");
  lines.push("Needs you:");
  if (model.doctor.length === 0) {
    lines.push("Nothing needs you.");
  } else {
    const shown = model.doctor.slice(0, limits.doctor);
    lines.push(...shown.map((item) => `- ${item}`));
    if (model.doctor.length > shown.length) {
      lines.push(`and ${model.doctor.length - shown.length} more`);
    }
  }

  // No safe fix
  lines.push("");
  lines.push("No safe fix:");
  const jobNoSafeFix = model.jobNoSafeFix ?? [];
  if (model.noSafeFix.length === 0 && jobNoSafeFix.length === 0) {
    lines.push("Every critical and high advisory has a planned fix job.");
  } else {
    for (const entry of model.noSafeFix) {
      lines.push(`- ${entry.name} (${entry.severity}): ${entry.reason}`);
    }
    // Jobs the Surgeon refused as unsafe, after the planner's entries: honest
    // refusals, listed but never failures.
    for (const entry of jobNoSafeFix) {
      lines.push(`- ${noSafeFixJobLabel(entry)}: ${entry.reason}`);
    }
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

  return lines.join("\n");
}

/** Builds the plain text summary, kept under the one-Discord-message budget. */
export function buildPlainSummary(
  model: MorningModel,
  options: BuildSummaryOptions = {},
): { subject: string; text: string } {
  let text = renderSummary(model, options, FULL_LIMITS);
  for (const limits of TRIM_LIMITS) {
    if (text.length <= MAX_SUMMARY_CHARS) {
      break;
    }
    text = renderSummary(model, options, limits);
  }
  if (text.length > MAX_SUMMARY_CHARS) {
    // Last resort: whole lines only, up to the budget.
    const cutoff = text.lastIndexOf("\n", MAX_SUMMARY_CHARS);
    text = text.slice(0, cutoff > 0 ? cutoff : MAX_SUMMARY_CHARS);
  }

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