/**
 * Readable Jira ticket names and descriptions for the night crew.
 *
 * ticketTitle turns a plan job into a short readable name (at most 60
 * characters) picked by the job's concern; ticketSummary wraps that name
 * with the job id, the form every crew ticket summary carries.
 * ticketDescription spells out the job and the four crew roles on the
 * ticket, so a reader of Jira alone knows who does what.
 */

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

/** Matches a package name right after an update or upgrade word. */
const UPDATED_PACKAGE = /\b(?:update|upgrade)\s+(\S+)/i;

/** Matches a package name after an update, upgrade or pins word. */
const PINNED_OR_UPDATED_PACKAGE = /\b(?:update|upgrade|pins)\s+(\S+)/i;

/** Matches a file name right after the word "in". */
const FILE_AFTER_IN = /\bin\s+(\S+)/;

/** The package name a title names after Update/Upgrade/pins, or "" when none. */
function namedPackage(title: string, pattern: RegExp): string {
  const match = pattern.exec(title);
  return match === null ? "" : match[1].replace(/[.,;:]+$/, "");
}

/** The file a title names after "in", or "" when it names none. */
function namedFile(title: string): string {
  const match = FILE_AFTER_IN.exec(title);
  return match === null ? "" : match[1].replace(/[.,;:]+$/, "");
}

/** The short generic name of a concern, used when the specific name grows too long. */
function genericTitle(concern: string): string {
  switch (concern) {
    case "deps":
      return "Upgrade an outdated package";
    case "security":
      return "Close a security finding";
    case "bugs":
      return "Fix a flagged bug";
    case "smells":
      return "Tidy up flagged code";
    default:
      return "Fix a flagged issue";
  }
}

/** The concern rule for one job title; never longer than the generic form. */
function titleForConcern(job: TicketJob): string {
  switch (job.concern) {
    case "tests":
      return "Get the test suite passing";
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
    default:
      return "Fix a flagged issue";
  }
}

/** The short readable name of a job, at most 60 characters, by its concern. */
export function ticketTitle(job: TicketJob): string {
  const name = titleForConcern(job);
  return name.length > TITLE_MAX_LENGTH ? genericTitle(job.concern) : name;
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
  lines.push(`Night: ${nightId}`);
  return lines.join("\n");
}