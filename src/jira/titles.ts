/**
 * Readable Jira ticket names and descriptions for the night crew.
 *
 * ticketTitle turns a plan job into a short readable name (at most 60
 * characters) picked by the job's concern; ticketSummary wraps that name
 * with the job id, the form every crew ticket summary carries.
 * ticketDescription spells out the job and the four crew roles on the
 * ticket, so a reader of Jira alone knows who does what. The three name the
 * job by concernFor, which falls back to guessConcern when the plan named no
 * concern, so a job event of a planless leg still reads like its work.
 */

import { trimTrailing } from "../text.js";

/** Longest a readable ticket name may grow; longer names fall back to the generic one. */
const TITLE_MAX_LENGTH = 60;

/** The job fields the ticket names and the description are built from. */
export interface TicketJob {
  /** The job id, like "J01"; it goes into the summary in parentheses. */
  id: string;
  /** The job's own title from the plan, like "Fix the 34 failing tests". */
  title: string;
  /** The concern that picks the title rule; empty when no plan is known. */
  concern: string;
  /** The concrete check the Verifier runs; absent for jobs the plan never named. */
  doneCondition?: string;
}

/** Matches a title that opens with an update or upgrade word. */
const TITLE_OPENS_UPDATE = /^(?:update|upgrade)\b/i;

/** Matches a package name right after an update or upgrade word. */
const UPDATED_PACKAGE = /\b(?:update|upgrade)\s+(\S+)/i;

/** Matches a package name after an update, upgrade or pins word. */
const PINNED_OR_UPDATED_PACKAGE = /\b(?:update|upgrade|pins)\s+(\S+)/i;

/** Matches a file name right after the word "in". */
const FILE_AFTER_IN = /\bin\s+(\S+)/;

/** Matches the count a tests job title carries before "failing test(s)". */
const FAILING_TESTS_COUNT = /\b(\d+)\s+failing\s+tests?\b/i;

/** Matches the words the planner puts in a tests job title when it found no file. */
const NO_KNOWN_FILE = /\bwith no known file\b/i;

/** The package name a title names after Update/Upgrade/pins, or "" when none. */
function namedPackage(title: string, pattern: RegExp): string {
  const match = pattern.exec(title);
  return match === null ? "" : trimTrailing(match[1], ".,;:");
}

/** The file a title names after "in", or "" when it names none. */
function namedFile(title: string): string {
  const match = FILE_AFTER_IN.exec(title);
  return match === null ? "" : trimTrailing(match[1], ".,;:");
}

/**
 * The count and noun a tests job title carries, like "10 failing tests" or
 * "1 failing test", or just "failing tests" when the title names no count.
 */
function failingTestsWord(title: string): string {
  const match = FAILING_TESTS_COUNT.exec(title);
  if (match === null) return "failing tests";
  const count = match[1];
  return count === "1" ? "1 failing test" : `${count} failing tests`;
}

/**
 * The name of a tests job: one that names a file after "in" carries the
 * file's base name and the count ("Fix 10 failing tests in test-https.js"),
 * the job for the failures with no known file keeps the count alone
 * ("Fix 3 failing tests"), and every other tests job keeps the suite name.
 */
function testsTitle(title: string): string {
  const file = namedFile(title);
  if (file !== "") {
    const base = file.slice(file.lastIndexOf("/") + 1);
    return `Fix ${failingTestsWord(title)} in ${base}`;
  }
  if (NO_KNOWN_FILE.test(title)) {
    return `Fix ${failingTestsWord(title)}`;
  }
  return "Get the test suite passing";
}

/** The short generic name of a concern, used when the specific name grows too long. */
function genericTitle(concern: string): string {
  switch (concern) {
    case "deps":
      return "Upgrade an outdated package";
    case "security":
      return "Close a security finding";
    case "tests":
      return "Fix failing tests";
    case "bugs":
      return "Fix a flagged bug";
    case "smells":
      return "Tidy up flagged code";
    case "coverage":
      return "Add tests for untested lines";
    default:
      return "Fix a flagged issue";
  }
}

/** A concern a job can carry, or "" when its own words imply none. */
export type Concern = "deps" | "security" | "tests" | "build" | "bugs" | "smells" | "coverage" | "";

/**
 * The concern a job's own words imply, for the nights whose log carries no
 * planner.plan and so no concern of their own. "" when they imply none.
 */
export function guessConcern(title: string, doneCondition = ""): Concern {
  const done = doneCondition.toLowerCase();
  if (done.includes("npm outdated")) return "deps";
  const text = `${title} ${done}`.toLowerCase();
  if (
    text.includes("npm audit") ||
    text.includes("advisory") ||
    text.includes("advisories") ||
    text.includes("cve") ||
    text.includes("vulnerab")
  ) {
    return "security";
  }
  if (text.includes("failing test") || text.includes("test suite")) return "tests";
  if (text.includes("untested line")) return "coverage";
  if (text.includes("build") || text.includes("compile")) return "build";
  if (text.includes("bug")) return "bugs";
  if (
    text.includes("smell") ||
    text.includes("tidy") ||
    text.includes("refactor") ||
    /\bcode\s+in\s+\S/.test(text)
  ) {
    return "smells";
  }
  if (TITLE_OPENS_UPDATE.test(title)) return "deps";
  return "";
}

/**
 * The concern a ticket names by: the plan's own concern when it has one, a
 * known concern always winning over what the job's words imply.
 */
function concernFor(job: TicketJob): string {
  return job.concern === "" ? guessConcern(job.title, job.doneCondition) : job.concern;
}

/** The concern rule for one job title; never longer than the generic form. */
function titleForConcern(job: TicketJob): string {
  switch (concernFor(job)) {
    case "tests":
      return testsTitle(job.title);
    case "build":
      return "Make the build pass again";
    case "deps": {
      const pkg = namedPackage(job.title, UPDATED_PACKAGE);
      return pkg === "" ? "Upgrade an outdated package" : `Upgrade ${pkg} safely`;
    }
    case "security": {
      const pkg = namedPackage(job.title, PINNED_OR_UPDATED_PACKAGE);
      if (pkg !== "") return `Close the ${pkg} security advisory`;
      const file = namedFile(job.title);
      if (file !== "") return `Close a security finding in ${file}`;
      return "Close a security finding";
    }
    case "bugs": {
      const file = namedFile(job.title);
      return file === "" ? "Fix a flagged bug" : `Fix a bug flagged in ${file}`;
    }
    case "smells": {
      const file = namedFile(job.title);
      return file === "" ? "Tidy up flagged code" : `Tidy up code in ${file}`;
    }
    case "coverage": {
      const file = namedFile(job.title);
      return file === "" ? "Add tests for untested lines" : `Add tests for ${file}`;
    }
    default:
      return "Fix a flagged issue";
  }
}

/** The short readable name of a job, at most 60 characters, by its concern. */
export function ticketTitle(job: TicketJob): string {
  const name = titleForConcern(job);
  return name.length > TITLE_MAX_LENGTH ? genericTitle(concernFor(job)) : name;
}

/** The Jira summary of a job: its readable name with the id in parentheses. */
export function ticketSummary(job: TicketJob): string {
  return `${ticketTitle(job)} (${job.id})`;
}

/**
 * The plain-text ticket description: what the job is, when it is done, and
 * who does what. The "What" and "Done when" lines are left out when the job
 * carries no title or no done condition, so a job event without a plan still
 * describes the crew roles and the night.
 */
export function ticketDescription(job: TicketJob, nightId: string): string {
  const lines: string[] = [];
  if (job.title !== "") lines.push(`What: ${job.title}`);
  const done = job.doneCondition ?? "";
  if (done !== "") lines.push(`Done when: ${done}`);
  lines.push("Who does what:");
  lines.push("- Omega plans the job and merges it");
  lines.push("- Tirion writes the fix");
  lines.push("- SonarQube checks it at the quality gate");
  lines.push("- A person steps in only if the crew gets stuck");
  lines.push("");
  lines.push(`Night: ${nightId}`);
  return lines.join("\n");
}