/**
 * The morning chat card: a short, scannable handover for chat.
 *
 * The same MorningModel as the plain summary, shaped for a chat window: one
 * emoji line per fact and one line per job, nothing else. The text stays in
 * the neutral "[label](url)" format; slackCard() turns it into the Slack
 * webhook payload, cardDiscordMessage() (in discord.ts) into the Discord one,
 * and buildCardButtons() carries the URLs as buttons instead of raw lines.
 */

import type { Complication, MorningModel, TreatmentEntry } from "../nurse/chart.js";
import { link, toSlack, trimTrailingSlashes } from "./links.js";

/** One chat button: its label, its emoji and the URL it opens. */
export interface CardButton {
  label: string;
  emoji: string;
  url: string;
}

/** Options for building the chat buttons. */
export interface BuildCardButtonsOptions {
  /** Public site origin, without a trailing slash. */
  siteUrl?: string;
  /** Full report URL. */
  reportUrl?: string;
  /** Ticket board URL. */
  ticketsUrl?: string;
  /** Workflow run URL. */
  runUrl?: string;
}

/** The longest job title a card line shows, ellipsis included. */
const MAX_TITLE_CHARS = 60;

/** The lines the merged, needs-a-human and no-safe-fix lists show. */
const MAX_MERGED_LINES = 3;
const MAX_NEEDS_YOU_LINES = 3;
const MAX_NO_SAFE_FIX_LINES = 3;

/** The longest the section text of a Slack card may be. */
const MAX_SLACK_SECTION_CHARS = 2900;

/** Cuts a title to the card's title budget, ellipsis included. */
function shortenTitle(title: string): string {
  return title.length <= MAX_TITLE_CHARS ? title : `${title.slice(0, MAX_TITLE_CHARS - 3).trimEnd()}...`;
}

/** The last part of a path: "tests/test-a.js" is "test-a.js", "request.js" stays. */
function baseName(file: string): string {
  const cut = file.lastIndexOf("/");
  return cut === -1 ? file : file.slice(cut + 1);
}

/** One row of the plain-title table: an anchored pattern and its two phrasings. */
interface TitleRule {
  /** The anchored pattern of the job title family; the path is its last group when it has one. */
  pattern: RegExp;
  /** True for failing-tests and upgrade jobs: the card shows these first. */
  early?: boolean;
  /** The phrasing of a done job. */
  done: (match: RegExpExecArray) => string;
  /** The phrasing of a job that is not done. */
  undone: (match: RegExpExecArray) => string;
}

/** "test" for a count of one, "tests" otherwise. */
function failingTestsWord(count: string): string {
  return Number(count) === 1 ? "test" : "tests";
}

/**
 * The failing-tests row, "Fix the N failing tests in <path>": the card orders
 * these jobs first and drops the ones the night's last measurement no longer
 * lists as failing.
 */
const FAILING_TESTS_RULE: TitleRule = {
  pattern: /^Fix the (\d+) failing tests? in (.+)$/,
  early: true,
  done: (match) => `${match[1]} failing ${failingTestsWord(match[1])} fixed in ${baseName(match[2])}`,
  undone: (match) => `${match[1]} failing ${failingTestsWord(match[1])} in ${baseName(match[2])}`,
};

/**
 * The plain-title table: the planner's job titles in their short card form.
 * The first pattern that matches wins, and "<file>" in every result is the
 * last part of the path the title names. The patterns are anchored and hold
 * no nested repeats: SonarQube flags slow ones.
 */
const TITLE_RULES: readonly TitleRule[] = [
  FAILING_TESTS_RULE,
  {
    pattern: /^Update (.+) to the latest version$/,
    done: (match) => `${match[1]} updated`,
    undone: (match) => `${match[1]} is out of date`,
  },
  {
    pattern: /^Upgrade (\S+) to \S+ in package\.json\b/,
    early: true,
    done: (match) => `${match[1]} upgraded`,
    undone: (match) => `${match[1]} needs an upgrade`,
  },
  {
    pattern: /^Add (?:a )?tests? for \d+ untested lines? in (.+) \(lines? [^)]*\)$/,
    done: (match) => `tests added for ${baseName(match[1])}`,
    undone: (match) => `${baseName(match[1])} needs tests`,
  },
  {
    pattern: /^Fix \d+ SonarQube vulnerabilit(?:y|ies) in (.+)$/,
    done: (match) => `weak spot closed in ${baseName(match[1])}`,
    undone: (match) => `weak spot in ${baseName(match[1])}`,
  },
  {
    pattern: /^Fix \d+ SonarQube bugs? in (.+)$/,
    done: (match) => `bug fixed in ${baseName(match[1])}`,
    undone: (match) => `bug in ${baseName(match[1])}`,
  },
  {
    pattern: /^Fix \d+ SonarQube code smells? in (.+)$/,
    done: (match) => `${baseName(match[1])} tidied up`,
    undone: (match) => `${baseName(match[1])} is untidy`,
  },
  {
    pattern: /^Remove or replace the devDependency ([^\s,]+)/,
    done: (match) => `${match[1]} removed`,
    undone: (match) => `${match[1]} is unsafe`,
  },
];

/** The first rule whose pattern matches the title, with its match; null when no rule does. */
function matchTitleRule(title: string): { rule: TitleRule; match: RegExpExecArray } | null {
  for (const rule of TITLE_RULES) {
    const match = rule.pattern.exec(title);
    if (match !== null) {
      return { rule, match };
    }
  }
  return null;
}

/**
 * A job title in its short card form: the first table rule that matches gives
 * the done or the not-done phrasing, with "<file>" the last part of the path
 * the title names; any other title comes back unchanged.
 */
export function plainTitle(title: string, done: boolean): string {
  const matched = matchTitleRule(title);
  return matched === null ? title : (done ? matched.rule.done : matched.rule.undone)(matched.match);
}

/** Cuts text to at most max characters at a line end, never mid-line when one is near. */
export function cutAtLineEnd(text: string, max: number): string {
  if (text.length <= max) {
    return text;
  }
  const cutoff = text.lastIndexOf("\n", max);
  return text.slice(0, cutoff > 0 ? cutoff : max);
}

/** The partial note of a partly fixed job: " · 16 of 20" when the partial text names the numbers, else " · partly fixed". */
const PARTIAL_NUMBERS = /fixed (\d+) of (\d+)/;

function partialNote(partial: string): string {
  const match = PARTIAL_NUMBERS.exec(partial);
  return match === null ? " · partly fixed" : ` · ${match[1]} of ${match[2]}`;
}

/** A job's card label: its shortened plain title, or its job id when it has no title. */
function jobLabel(title: string | undefined, jobId: string, done: boolean): string {
  const trimmed = title === undefined ? "" : title.trim();
  return trimmed === "" ? jobId : shortenTitle(plainTitle(trimmed, done));
}

/**
 * The merged jobs in card order: failing-tests and upgrade jobs first, then
 * everything else in the order the model lists them. The sort is stable, so
 * "else" really keeps the order.
 */
function sortTreatmentsForCard(treatments: readonly TreatmentEntry[]): TreatmentEntry[] {
  const rank = (treatment: TreatmentEntry): number => {
    const matched = matchTitleRule(treatment.title.trim());
    return matched !== null && matched.rule.early === true ? 0 : 1;
  };
  return [...treatments].sort((left, right) => rank(left) - rank(right));
}

/**
 * True when a needs-a-human job's failing-tests title names a test file the
 * night's last measurement no longer lists as failing: another fix already
 * brought its tests back, so the card drops the line. An unknown list drops
 * nothing; a title that is not a failing-tests title is never dropped.
 */
function curedFailingTests(complication: Complication, stillFailingFiles: string[] | undefined): boolean {
  if (stillFailingFiles === undefined) {
    return false;
  }
  const matched = matchTitleRule(complication.title?.trim() ?? "");
  if (matched === null || matched.rule !== FAILING_TESTS_RULE) {
    return false;
  }
  return !stillFailingFiles.includes(matched.match[2]);
}

/**
 * The card's job lines: merged jobs first, then needs-a-human, then the
 * Surgeon's no-safe-fix refusals, each job once. No job ids, no headers, no
 * reasons: the report has them. With a known page base every line links to the
 * night's page for its job; otherwise a merged title links to its commit link
 * when that is an http URL, as today, and the rest stay plain.
 */
function buildJobLines(model: MorningModel, pageBase: string): { merged: string[]; needsYou: string[]; noSafeFix: string[] } {
  const hasPage = pageBase !== "";
  const merged = sortTreatmentsForCard(model.treatments).map((treatment) => {
    const url = hasPage ? `${pageBase}/${treatment.jobId}` : treatment.commitLink ?? undefined;
    const commit = link(jobLabel(treatment.title, treatment.jobId, true), url);
    const note = treatment.partial === undefined ? "" : partialNote(treatment.partial);
    return `✅ ${commit}${note}`;
  });
  const mergedJobIds = new Set(model.treatments.map((treatment) => treatment.jobId));

  // Each job's last "needs a human" complication; the map keeps first-seen order.
  const needsHuman = new Map<string, Complication>();
  for (const complication of model.complications) {
    if (complication.kind === "needs a human" && complication.job !== undefined) {
      needsHuman.set(complication.job, complication);
    }
  }

  const needsYou: string[] = [];
  for (const [job, complication] of needsHuman) {
    if (mergedJobIds.has(job) || curedFailingTests(complication, model.stillFailingFiles)) {
      continue;
    }
    const url = hasPage ? `${pageBase}/${job}` : undefined;
    needsYou.push(`🙋 ${link(jobLabel(complication.title, job, false), url)}`);
  }

  const claimed = new Set<string>([...mergedJobIds, ...needsHuman.keys()]);
  const noSafeFix: string[] = [];
  for (const entry of model.jobNoSafeFix ?? []) {
    if (claimed.has(entry.jobId)) {
      continue;
    }
    const url = hasPage ? `${pageBase}/${entry.jobId}` : undefined;
    noSafeFix.push(`🛑 ${link(jobLabel(entry.title, entry.jobId, false), url)} · no safe fix`);
  }

  return { merged, needsYou, noSafeFix };
}

/**
 * One list's lines: the ones it shows, and its "and N more" line when it runs
 * over its cap. The more line links to moreUrl when one is given.
 */
function renderList(emoji: string, items: readonly string[], max: number, moreUrl?: string): string[] {
  if (items.length <= max) {
    return [...items];
  }
  const more = `${emoji} and ${items.length - max} more`;
  return [...items.slice(0, max), moreUrl === undefined ? more : link(more, moreUrl)];
}

/** Options for building the chat card. */
export interface BuildChatCardOptions {
  /** Public site origin, without a trailing slash. */
  siteUrl?: string;
}

/**
 * Builds the morning chat card: the same facts as the plain summary, shaped
 * for a chat window. The text is neutral "[label](url)" and "**bold**"
 * markdown; slackCard() and cardDiscordMessage() render it for each app.
 * With a known siteUrl and a known run stamp every job line links to the
 * night's page for its job, and the merged list's "and N more" line links to
 * the night's fixes; otherwise a merged title links to its commit link when
 * that is an http URL, as today, and the rest stay plain. The buttons from
 * buildCardButtons() carry the other URLs.
 */
export function buildChatCard(model: MorningModel, options: BuildChatCardOptions = {}): { subject: string; text: string } {
  const siteUrl = trimTrailingSlashes(options.siteUrl ?? "");
  const runStamp = model.runStamp ?? "";
  const pageBase = siteUrl !== "" && runStamp !== "" ? `${siteUrl}/nights/${runStamp}` : "";
  const fixCount = model.treatments.length;
  const fixWord = fixCount === 1 ? "1 fix" : `${fixCount} fixes`;

  const lines: string[] = [];
  if (fixCount === 0) {
    lines.push(`🌧 **No fix merged on ${model.patientName} tonight**`);
  } else {
    lines.push(`☀️ **${fixWord} merged on ${model.patientName}**`);
  }

  // The shift line: the time when it is known, the stop part only when the night restarted.
  const shiftParts: string[] = [];
  if (model.hoursOnShift !== null) {
    shiftParts.push(`⏱ ${model.hoursOnShift.toFixed(1)} h on shift`);
  }
  if (model.restarts === 1) {
    shiftParts.push("🔌 stopped once, carried on");
  } else if (model.restarts > 1) {
    shiftParts.push(`🔌 stopped ${model.restarts} times, carried on`);
  }
  if (shiftParts.length > 0) {
    lines.push(shiftParts.join(" · "));
  }

  // The security line: only when both numbers are known and differ.
  const audit = model.vitalsRows.find((row) => row.label === "npm audit findings");
  if (audit !== undefined && audit.before !== null && audit.after !== null && audit.before !== audit.after) {
    lines.push(`🛡 Security warnings ${audit.before} → ${audit.after}`);
  }

  // The job lines, after an empty line when there is at least one.
  const items = buildJobLines(model, pageBase);
  const jobLines = [
    ...renderList("✅", items.merged, MAX_MERGED_LINES, pageBase === "" ? undefined : `${pageBase}#fixes`),
    ...renderList("🙋", items.needsYou, MAX_NEEDS_YOU_LINES),
    ...renderList("🛑", items.noSafeFix, MAX_NO_SAFE_FIX_LINES),
  ];
  if (jobLines.length > 0) {
    lines.push("");
    lines.push(...jobLines);
  }

  const subject = `Lazarus night report: ${fixWord} merged on ${model.patientName}`;
  return { subject, text: lines.join("\n") };
}

/**
 * The chat buttons, in order: "Watch your night" when at least one fix merged
 * and the run stamp is known, then Report, Tickets, See everything and Run.
 * Each only when its URL is known; only http and https URLs survive; at most
 * five buttons.
 */
export function buildCardButtons(
  model: MorningModel,
  options: BuildCardButtonsOptions = {},
): CardButton[] {
  const siteUrl = trimTrailingSlashes(options.siteUrl ?? "");
  const runStamp = model.runStamp ?? "";
  const buttons: CardButton[] = [];
  const add = (label: string, emoji: string, url: string | undefined): void => {
    if (url !== undefined) {
      buttons.push({ label, emoji, url });
    }
  };

  add(
    "Watch your night",
    "▶️",
    siteUrl !== "" && runStamp !== "" && model.treatments.length > 0
      ? `${siteUrl}/comeback/${runStamp}`
      : undefined,
  );
  add("Report", "📄", options.reportUrl);
  add("Tickets", "🎫", options.ticketsUrl);
  add("See everything", "🔎", siteUrl !== "" ? `${siteUrl}/proof` : undefined);
  add("Run", "🧾", options.runUrl);

  return buttons.filter((button) => /^https?:\/\//i.test(button.url)).slice(0, 5);
}

/** One Slack button element; the first button of a card carries style "primary". */
interface SlackButtonElement {
  type: "button";
  text: { type: "plain_text"; text: string; emoji: true };
  url: string;
  style?: "primary";
}

/** A Slack block: a section of mrkdwn text, or the button row. */
type SlackBlock =
  | { type: "section"; text: { type: "mrkdwn"; text: string } }
  | { type: "actions"; elements: SlackButtonElement[] };

/** The full Slack webhook payload for one chat card. */
export interface SlackCardPayload {
  text: string;
  unfurl_links: false;
  unfurl_media: false;
  blocks: SlackBlock[];
}

/**
 * The full Slack webhook payload for one card: the neutral text as Slack
 * mrkdwn, the section text cut at a line end to 2900 characters, and one
 * actions block with a button per URL — the first styled "primary". No
 * actions block without buttons.
 */
export function slackCard(text: string, buttons: readonly CardButton[]): SlackCardPayload {
  const slackText = toSlack(text);
  const blocks: SlackBlock[] = [
    { type: "section", text: { type: "mrkdwn", text: cutAtLineEnd(slackText, MAX_SLACK_SECTION_CHARS) } },
  ];
  if (buttons.length > 0) {
    const elements = buttons.map((button, index) => ({
      type: "button" as const,
      text: { type: "plain_text" as const, text: `${button.emoji} ${button.label}`, emoji: true as const },
      url: button.url,
      ...(index === 0 ? { style: "primary" as const } : {}),
    }));
    blocks.push({ type: "actions", elements });
  }
  return { text: slackText, unfurl_links: false, unfurl_media: false, blocks };
}