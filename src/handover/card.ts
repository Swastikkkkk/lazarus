/**
 * The morning chat card: a short, scannable handover for chat.
 *
 * The same MorningModel as the plain summary, shaped for a chat window:
 * emoji headers, one line per job, and nothing else. One Discord message
 * fits 2000 characters; the card stays under 1900 so it always fits one.
 */

import type { Complication, MorningModel } from "../nurse/chart.js";

/** Options for building the chat card. */
export interface BuildChatCardOptions {
  /** Full report URL, shown as a link line when given. */
  reportUrl?: string;
  /** Workflow run URL, shown as a link line when given. */
  runUrl?: string;
}

/** One card list: its header line and its bullet items. */
interface CardList {
  header: string;
  items: string[];
}

/** The card stays under this many characters so one Discord message fits it. */
const MAX_CARD_CHARS = 1900;

/** The longest job title a list shows, ellipsis included. */
const MAX_TITLE_CHARS = 70;

/** The longest needs-a-human reason a list shows, ellipsis included. */
const MAX_REASON_CHARS = 90;

/** Items a list shows before a "+N more" line. */
const MAX_LIST_ITEMS = 4;

/** A list this long or shorter shows every item; a "+1 more" is never written. */
const FULL_LIST_ITEMS = MAX_LIST_ITEMS + 1;

/** Cuts a title to the card's title budget, ellipsis included. */
function shortenTitle(title: string): string {
  return title.length <= MAX_TITLE_CHARS ? title : `${title.slice(0, MAX_TITLE_CHARS - 3).trimEnd()}...`;
}

/**
 * Shortens every absolute path to its last two parts, so runner paths stay
 * readable without the whole checkout in front of them. URLs (scheme://)
 * and slashes inside words are left alone.
 */
function shortenPaths(text: string): string {
  return text.replace(/(?<![:\w/])(?:\/[\w.@+-]+){2,}/g, (match) => {
    const parts = match.split("/").filter((part) => part !== "");
    return parts.slice(-2).join("/");
  });
}

/** Strips the "J07 needs a human after 2 attempts:" opener from a reason. */
function stripNeedsHumanPrefix(job: string, text: string): string {
  const prefix = `${job} needs a human`;
  if (!text.startsWith(prefix)) {
    return text;
  }
  const colon = text.indexOf(":", prefix.length);
  return colon === -1 ? text : text.slice(colon + 1).trimStart();
}

/** One needs-a-human job's reason: its first line, the opener removed, paths shortened, cut at the budget. */
function needsHumanReason(job: string, complication: Complication): string {
  let reason = stripNeedsHumanPrefix(job, complication.text.split("\n")[0] ?? "");
  reason = shortenPaths(reason).trim();
  if (reason.length <= MAX_REASON_CHARS) {
    return reason;
  }
  return `${reason.slice(0, MAX_REASON_CHARS - 3).trimEnd()}...`;
}

/**
 * One bullet item: the job id with its title, the title cut to the budget, and
 * the partial text when the job was only partly fixed. Only the title is ever
 * cut: the job id and the partial text are never the part that is cut.
 */
function bulletItem(jobId: string, title: string | undefined, partial?: string): string {
  const cut = title === undefined || title.trim() === "" ? "" : ` ${shortenTitle(title)}`;
  const note = partial === undefined ? "" : ` (${partial})`;
  return `• ${jobId}${cut}${note}`;
}

/**
 * The three card lists' items. A job appears in one list only, the first
 * list that claims it: merged jobs, then needs-a-human jobs, then the
 * Surgeon's no-safe-fix refusals.
 */
function buildListItems(model: MorningModel): { merged: string[]; needsYou: string[]; noSafeFix: string[] } {
  const merged = model.treatments.map((treatment) =>
    bulletItem(treatment.jobId, treatment.title, treatment.partial),
  );
  const mergedJobIds = new Set(model.treatments.map((treatment) => treatment.jobId));

  // Each job's last "needs a human" complication; the map keeps first-seen order.
  const needsHumanByJob = new Map<string, Complication>();
  for (const complication of model.complications) {
    if (complication.kind === "needs a human" && complication.job !== undefined) {
      needsHumanByJob.set(complication.job, complication);
    }
  }

  const needsYou: string[] = [];
  for (const [job, complication] of needsHumanByJob) {
    if (mergedJobIds.has(job)) {
      continue;
    }
    needsYou.push(`• ${job} ${needsHumanReason(job, complication)}`);
  }

  const claimed = new Set<string>([...mergedJobIds, ...needsHumanByJob.keys()]);
  const noSafeFix: string[] = [];
  for (const entry of model.jobNoSafeFix ?? []) {
    if (claimed.has(entry.jobId)) {
      continue;
    }
    noSafeFix.push(bulletItem(entry.jobId, entry.title));
  }

  return { merged, needsYou, noSafeFix };
}

/** Renders one list: the header, the items it shows, and a "+N more" line. */
function renderList(list: CardList): string[] {
  const lines = [list.header];
  const shown = list.items.length <= FULL_LIST_ITEMS ? list.items : list.items.slice(0, MAX_LIST_ITEMS);
  lines.push(...shown);
  const rest = list.items.length - shown.length;
  if (rest > 1) {
    lines.push(`+${rest} more`);
  }
  return lines;
}

/** The whole card text from the lists and their counts; empty lines separate the sections. */
function renderCard(
  model: MorningModel,
  options: BuildChatCardOptions,
  lists: readonly CardList[],
  counts: { needsYou: number; noSafeFix: number },
): string {
  const hours = model.hoursOnShift === null ? "unknown" : model.hoursOnShift.toFixed(1);
  const handover = model.restarts === 1 ? "handover" : "handovers";
  const lines = [
    `🫀 Lazarus night on ${model.patientName}`,
    `⏱ ${hours} h on shift · 🔁 ${model.restarts} ${handover}`,
    `✅ ${model.treatments.length} merged · 🛑 ${counts.noSafeFix} no safe fix · 🙋 ${counts.needsYou} need you`,
  ];
  const audit = model.vitalsRows.find((row) => row.label === "npm audit findings");
  if (audit !== undefined && audit.before !== null && audit.after !== null) {
    lines.push(`🩺 Warnings ${audit.before} → ${audit.after}`);
  }
  const knownCount = model.knownNoSafeFix.length;
  if (knownCount > 0) {
    const findingWord = knownCount === 1 ? "finding" : "findings";
    lines.push(`🧠 ${knownCount} known ${findingWord} with no safe fix, unchanged`);
  }

  if (lists.length > 0) {
    lines.push("");
    for (const list of lists) {
      lines.push(...renderList(list));
    }
  }

  const links: string[] = [];
  if (options.reportUrl !== undefined && options.reportUrl !== "") {
    links.push(`📄 Report: ${options.reportUrl}`);
  }
  if (options.runUrl !== undefined && options.runUrl !== "") {
    links.push(`🔗 Run: ${options.runUrl}`);
  }
  if (links.length > 0) {
    lines.push("");
    lines.push(...links);
  }

  return lines.join("\n");
}

/**
 * Builds the morning chat card: the same facts as the plain summary, shaped
 * for a chat window. The text stays under 1900 characters; when it runs over,
 * list items drop from the end of the longest list first.
 */
export function buildChatCard(
  model: MorningModel,
  options: BuildChatCardOptions = {},
): { subject: string; text: string } {
  const items = buildListItems(model);
  const lists: CardList[] = [];
  if (items.merged.length > 0) {
    lists.push({ header: "✅ Merged", items: items.merged });
  }
  if (items.needsYou.length > 0) {
    lists.push({ header: "🙋 Needs you", items: items.needsYou });
  }
  if (items.noSafeFix.length > 0) {
    lists.push({ header: "🛑 No safe fix", items: items.noSafeFix });
  }
  const counts = { needsYou: items.needsYou.length, noSafeFix: items.noSafeFix.length };

  let text = renderCard(model, options, lists, counts);
  // Over budget: drop list items from the end of the longest list first.
  while (text.length >= MAX_CARD_CHARS) {
    let longest = -1;
    for (let index = 0; index < lists.length; index++) {
      const candidate = lists[index]!;
      if (longest === -1 || candidate.items.length > lists[longest]!.items.length) {
        longest = index;
      }
    }
    if (longest === -1 || lists[longest]!.items.length === 0) {
      break;
    }
    lists[longest]!.items.pop();
    if (lists[longest]!.items.length === 0) {
      lists.splice(longest, 1);
    }
    text = renderCard(model, options, lists, counts);
  }
  if (text.length >= MAX_CARD_CHARS) {
    // Last resort: whole lines only, up to the budget.
    const cutoff = text.lastIndexOf("\n", MAX_CARD_CHARS - 1);
    text = text.slice(0, cutoff > 0 ? cutoff : MAX_CARD_CHARS - 1);
  }

  const fixCount = model.treatments.length;
  const fixWord = fixCount === 1 ? "1 fix" : `${fixCount} fixes`;
  const subject = `Lazarus night report: ${fixWord} merged on ${model.patientName}`;

  return { subject, text };
}
