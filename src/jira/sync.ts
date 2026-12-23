/**
 * Turns night log events into Jira tickets.
 *
 * createJiraSync wires a LogEvent stream to a JiraClient: every job of a
 * night gets one ticket, found again by its "lz-<night>-<job>" label so a
 * resumed night never makes a duplicate. A night files at most maxTickets
 * tickets (default 4); once the cap is reached, events for jobs without a
 * ticket are ignored, while jobs that already have one keep moving.
 * The work an event queues runs on one promise chain per job, so calls for
 * one ticket always run in order, and onEvent returns that chain so callers
 * and tests can await it.
 *
 * onEvent never throws: a failing Jira call abandons the rest of that
 * event's work and its message goes to warn instead. Events named
 * "jira.*" are ignored, so the sync's own writes can never loop back.
 *
 * A job.partial event only comments: "Partly fixed: <note>" goes to the
 * ticket and, on the shared issue chain, to its GitHub issue, with no
 * status, label or assignee change and no chat line, closed issues included.
 *
 * With a notifier, every created ticket and every real status move posts one
 * line to chat; with an issue tracker, every ticket is linked to a GitHub
 * issue both ways. A link that failed retries on every later event of its
 * job, at most three tries per ticket, with issue writes spread one at a time
 * across all jobs; each failure warns once with the method, path and status,
 * never a token. A failing mirror only warns and never stops the night. A
 * chat line that never arrives answers false; its short failure texts warn
 * once each and never stop the ticket's own work.
 */

import type { LogEvent } from "../log/jsonl-logger.js";
import type { JiraClient } from "./client.js";
import type { IssueTracker, TrackedIssue } from "./issues.js";
import { formatLine, type JiraLineAgent, type JiraNotifier } from "./notify.js";
import { ticketDescription, ticketSummary } from "./titles.js";
import { trimTrailingSlashes } from "../handover/links.js";

/** The label every night-crew ticket carries. */
const CREW_LABEL = "lazarus";

/** Tickets one night files when no maxTickets option says otherwise. */
export const DEFAULT_MAX_TICKETS = 4;

/** Longest comment text sent to Jira, on the ticket and on the GitHub issue. */
const COMMENT_MAX_LENGTH = 140;

/** Agent labels, one per crew role. */
const AGENT_OMEGA = "agent-omega";
const AGENT_TIRION = "agent-tirion";
const AGENT_SONARQUBE = "agent-sonarqube";
const AGENT_HUMAN = "agent-human";

/** The crew role names behind the agent-* labels: omega, tirion, sonarqube, human. */
const AGENT_NAMES = [AGENT_OMEGA, AGENT_TIRION, AGENT_SONARQUBE, AGENT_HUMAN].map((label) =>
  label.replace(/^agent-/, ""),
);

/** The GitHub issue label every night-job issue carries. */
const ISSUE_JOB_LABEL = "night-job";
/** The GitHub issue label marking a ticket that waits for a person. */
const ISSUE_NEEDS_HUMAN_LABEL = "needs-a-person";
/** How many times one ticket's issue link is tried across the whole night. */
const MAX_LINK_TRIES = 3;
/** The status names that end a ticket's life and close its GitHub issue. */
const STATUS_DONE = "Done";
const STATUS_NO_SAFE_FIX = "No safe fix";
const STATUS_NEEDS_HUMAN = "Needs a person";
/** The display name each crew role is posted under, matching formatLine's names. */
const AGENT_DISPLAY_NAMES: Record<JiraLineAgent, string> = {
  omega: "Omega",
  tirion: "Tirion",
  sonarqube: "SonarQube",
  human: "a person",
};

/**
 * Reads the "omega=<id>,tirion=<id>,sonarqube=<id>,human=<id>" account map
 * from the environment into a map from agent name to account id. Spaces
 * around names and ids are ignored; unknown names and empty ids are dropped.
 */
export function parseAgentAccounts(text: string): Record<string, string> {
  const accounts: Record<string, string> = {};
  for (const entry of text.split(",")) {
    const trimmed = entry.trim();
    if (trimmed === "") continue;
    const separator = trimmed.indexOf("=");
    if (separator <= 0) continue;
    const name = trimmed.slice(0, separator).trim();
    const accountId = trimmed.slice(separator + 1).trim();
    if (accountId === "" || !AGENT_NAMES.includes(name)) continue;
    accounts[name] = accountId;
  }
  return accounts;
}

/** Options for {@link createJiraSync}. */
export interface JiraSyncOptions {
  /** Called with the message of every Jira error and every missing status. */
  warn: (message: string) => void;
  /** The account id per agent name; a ticket handed to an agent is assigned to that account. */
  agentAccounts?: Record<string, string>;
  /** Posts one chat line per created ticket and real status move; null or absent posts nothing. */
  notifier?: JiraNotifier | null;
  /** Links every ticket to a GitHub issue; null or absent leaves GitHub alone. */
  issues?: IssueTracker | null;
  /** The Jira site's base URL, for the ticket link inside a GitHub issue body. */
  jiraBaseUrl?: string;
  /**
   * The patient repo's GitHub https URL. A merged job's chat line links its
   * "merged" words to the commit only when this is set and the merge was
   * pushed; without it the commit is not public and stays unlinked.
   */
  patientRepoUrl?: string;
  /** Most tickets the night files; absent or nullish uses {@link DEFAULT_MAX_TICKETS}. */
  maxTickets?: number;
}

/** The event-to-ticket bridge one night talks through. */
export interface JiraSync {
  /** Feeds one log event; resolves when the work it queued is done. Never rejects. */
  onEvent(event: LogEvent): Promise<void>;
}

/** One job on the plan, as the planner.plan detail carries it. */
interface PlanJob {
  id: string;
  title: string;
  concern: string;
  doneCondition: string;
}

/** One ticket this sync owns, with the state it believes the issue has. */
interface Ticket {
  key: string;
  labels: string[];
  /** The status name the ticket was last really moved to; "" until the first move. */
  status: string;
  /** The summary the ticket was filed under. */
  summary: string;
  /** The GitHub issue linked to the ticket, when the tracker is wired and answered. */
  issue?: TrackedIssue;
  /** The marker label the ticket's GitHub issue is found by. */
  marker: string;
  /** The job description the ticket's GitHub issue body carries. */
  description: string;
}

/** What one job event does to its ticket. */
interface EventAction {
  /** The agent-* label of the role this event belongs to. */
  agentLabel: string;
  /** The status to move the ticket to; undefined leaves the status alone. */
  status?: string;
  /** The comment to add, before cutting. */
  comment?: string;
  /** True when the event's comment also goes to the ticket's GitHub issue, on the shared issue chain, with no status move and no chat line. */
  issueComment?: boolean;
  /** The sha of a merged job's commit, set on job.merged events. */
  commitSha?: string;
  /** True when the merged commit was pushed to the patient repo, so it is public on GitHub. */
  pushed?: boolean;
  /** True when the job reached Done without a merge, because it was already done. */
  alreadyDone?: boolean;
}

/** Lowercases and replaces every character outside a-z 0-9 - with a dash. */
function sanitizeLabel(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9-]/g, "-");
}

/** The label a night's job ticket is found by, like lz-night-50683476196-j01. */
function jobTicketLabel(nightId: string, jobId: string): string {
  return `lz-${sanitizeLabel(nightId)}-${sanitizeLabel(jobId)}`;
}

/** Matches an absolute path of two or more segments, like /home/runner/work/x. */
const ABSOLUTE_PATH = /\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+/g;

/** Shortens every absolute path in the text to its last two parts. */
function shortenPaths(text: string): string {
  return text.replace(ABSOLUTE_PATH, (path) => {
    const parts = path.split("/").filter((part) => part !== "");
    return parts.slice(-2).join("/");
  });
}

/** Cuts a comment to its first line and to 140 characters. */
function cutComment(text: string): string {
  return shortenPaths(text).split("\n")[0].slice(0, COMMENT_MAX_LENGTH);
}

/** The crew role behind an agent-* label, like "tirion"; the four labels are the four roles. */
function agentNameFor(agentLabel: string): JiraLineAgent {
  return agentLabel.replace(/^agent-/, "") as JiraLineAgent;
}

/** The chat display name of the crew role behind an agent-* label, like "Tirion". */
function agentDisplayName(agentLabel: string): string {
  return AGENT_DISPLAY_NAMES[agentNameFor(agentLabel)];
}

/** The GitHub issue comment for one real move: "Status · Agent", plus the move's own comment. */
function moveText(status: string, agentLabel: string, comment?: string): string {
  const lines = [`${status} · ${agentDisplayName(agentLabel)}`];
  const cut = comment === undefined ? "" : cutComment(comment);
  if (cut !== "") lines.push(cut);
  return lines.join("\n");
}

/** The GitHub issue body: the job description, the Jira ticket link, then the marker last. */
function issueBody(description: string, ticketUrl: string, marker: string): string {
  const lines = [description];
  if (ticketUrl !== "") lines.push("", ticketUrl);
  lines.push("", marker);
  return lines.join("\n");
}

/** Reads one string field from an unknown detail object. */
function detailString(detail: unknown, field: string): string {
  if (typeof detail !== "object" || detail === null) return "";
  const value = (detail as Record<string, unknown>)[field];
  return typeof value === "string" ? value : "";
}

/** Reads the first entry of a detail string array, like detail.reasons. */
function detailFirstReason(detail: unknown): string {
  if (typeof detail !== "object" || detail === null) return "";
  const reasons = (detail as Record<string, unknown>).reasons;
  if (!Array.isArray(reasons)) return "";
  const first = reasons[0];
  return typeof first === "string" ? first : "";
}

/** Reads a boolean field from an unknown detail object. */
function detailBoolean(detail: unknown, field: string): boolean {
  if (typeof detail !== "object" || detail === null) return false;
  return (detail as Record<string, unknown>)[field] === true;
}

/** Reads the plan's jobs from a planner.plan detail, skipping broken entries. */
function planJobs(detail: unknown): PlanJob[] {
  if (typeof detail !== "object" || detail === null) return [];
  const jobs = (detail as Record<string, unknown>).jobs;
  if (!Array.isArray(jobs)) return [];
  const parsed: PlanJob[] = [];
  for (const entry of jobs) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id === "") continue;
    parsed.push({
      id: record.id,
      title: typeof record.title === "string" ? record.title : "",
      concern: typeof record.concern === "string" ? record.concern : "",
      doneCondition: typeof record.doneCondition === "string" ? record.doneCondition : "",
    });
  }
  return parsed;
}

/** The first seven characters of the merged commit, or "unknown" without one. */
function mergeSha(detail: unknown): string {
  const sha = detailString(detail, "commitSha");
  return sha === "" ? "unknown" : sha.slice(0, 7);
}

/**
 * The GitHub commit url of a merged job, or undefined when the commit is not
 * public: only a merge that was pushed to the patient repo gets one, and only
 * when the repo's https URL is known to the sync.
 */
function commitUrlFor(action: EventAction, patientRepoUrl: string): string | undefined {
  if (action.commitSha === undefined || action.pushed !== true || patientRepoUrl === "") return undefined;
  return `${patientRepoUrl}/commit/${action.commitSha}`;
}

/** Maps one job event to what it does to its ticket; null for events to ignore. */
function actionFor(event: LogEvent): EventAction | null {
  switch (event.event) {
    case "job.started":
    case "surgeon.started":
      return { agentLabel: AGENT_TIRION, status: "In Progress" };
    case "tests.result":
    case "gate.result":
      return { agentLabel: AGENT_SONARQUBE, status: "Gate" };
    case "job.merged": {
      const sha = detailString(event.detail, "commitSha").trim();
      return {
        agentLabel: AGENT_OMEGA,
        status: STATUS_DONE,
        comment: `Merged: ${mergeSha(event.detail)}`,
        commitSha: sha === "" ? undefined : sha,
        pushed: detailBoolean(event.detail, "pushed"),
      };
    }
    case "job.already_done":
      return { agentLabel: AGENT_OMEGA, status: STATUS_DONE, comment: "Already done", alreadyDone: true };
    case "job.no_safe_fix":
      return { agentLabel: AGENT_OMEGA, status: STATUS_NO_SAFE_FIX, comment: detailString(event.detail, "reason") };
    case "job.needs_human":
      return { agentLabel: AGENT_HUMAN, status: STATUS_NEEDS_HUMAN, comment: detailFirstReason(event.detail) };
    case "job.partial":
      // A partly fixed job keeps its status, label and assignee; only the
      // comment tells what is left, on the ticket and on its GitHub issue.
      return {
        agentLabel: AGENT_OMEGA,
        comment: `Partly fixed: ${detailString(event.detail, "note")}`,
        issueComment: true,
      };
    case "job.rejected":
      // A rejected attempt keeps its status and label; the comment tells why.
      return { agentLabel: AGENT_OMEGA, comment: `Attempt rejected at ${detailString(event.detail, "stage")}: ${detailFirstReason(event.detail)}` };
    default:
      return null;
  }
}

/** Swaps the agent-* label for the new one, in place, and keeps every other label. */
function withAgentLabel(labels: string[], agentLabel: string): string[] {
  const next: string[] = [];
  let replaced = false;
  for (const label of labels) {
    if (label.startsWith("agent-")) {
      if (!replaced) next.push(agentLabel);
      replaced = true;
      continue;
    }
    next.push(label);
  }
  if (!replaced) next.push(agentLabel);
  return next;
}

function sameLabels(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((label, index) => label === right[index]);
}

/**
 * Builds the event-to-Jira bridge for one night.
 *
 * The creation inputs differ by path: the planner.plan event files tickets
 * with concern, done condition and night; a job event whose plan was missed
 * files one from the plan's job when the plan named it, else from its own
 * detail.title, carrying the event's agent label right away (agent-omega
 * for a rejection, which never relabels). Both paths name the ticket with
 * ticketSummary and describe it with ticketDescription.
 */
export function createJiraSync(client: JiraClient, options: JiraSyncOptions): JiraSync {
  const warn = options.warn;
  const agentAccounts = options.agentAccounts ?? {};
  const notifier = options.notifier ?? null;
  const issues = options.issues ?? null;
  const jiraBaseUrl = options.jiraBaseUrl ?? "";
  const patientRepoUrl = trimTrailingSlashes((options.patientRepoUrl ?? "").trim());
  const maxTickets = options.maxTickets ?? DEFAULT_MAX_TICKETS;
  /** The night id from night.started or night.resumed; job events before it are ignored. */
  let nightId = "";
  /** Tickets this night has filed, created or found, against the cap. */
  let filedTickets = 0;
  /** One ticket per job id, found or created on first contact. */
  const tickets = new Map<string, Ticket>();
  /** The plan's jobs by id, so a late job event can take concern and done condition. */
  const planned = new Map<string, PlanJob>();
  /** Status names the board already lacked; each is warned about once. */
  const missingStatuses = new Set<string>();
  /** Agent names whose assign already failed; each is warned about once. */
  const failedAssignments = new Set<string>();
  /** Chat failure texts already warned about; each distinct text warns once. */
  const warnedNotifyFailures = new Set<string>();
  /** One promise chain per job: calls for one ticket run in order. */
  const chains = new Map<string, Promise<void>>();
  /** Issue-link tries spent per ticket; at most MAX_LINK_TRIES in total. */
  const linkTries = new Map<string, number>();
  /** Tickets whose link failure already went to warn; each warns once. */
  const linkWarned = new Set<string>();
  /** One shared chain: issue writes across all jobs run one at a time. */
  let issueChain: Promise<void> = Promise.resolve();

  /** Reports a failure through warn; warn itself must never break the chain. */
  function warnMessage(message: string): void {
    try {
      warn(message);
    } catch {
      // A broken warn must not take the night down; the chain moves on.
    }
  }

  /**
   * Warns each distinct failure text the notifier hands out, once per text.
   * A failed chat line never stops the ticket's own work.
   */
  function drainNotifyFailures(chat: JiraNotifier): void {
    for (const text of chat.lastFailures()) {
      if (!warnedNotifyFailures.has(text)) {
        warnedNotifyFailures.add(text);
        warnMessage(text);
      }
    }
  }

  /** Queues one task behind the job's chain; errors go to warn, never to the caller. */
  function enqueue(jobId: string, task: () => Promise<void>): Promise<void> {
    const previous = chains.get(jobId) ?? Promise.resolve();
    const run = previous.then(async () => {
      try {
        await task();
      } catch (error) {
        warnMessage(error instanceof Error ? error.message : String(error));
      }
    });
    chains.set(jobId, run);
    return run;
  }

  /** The browse URL of one ticket on the Jira site, or "" without a base URL. */
  function ticketUrl(key: string): string {
    return jiraBaseUrl === "" ? "" : `${jiraBaseUrl}/browse/${key}`;
  }

  /** Posts the one "created" chat line for a freshly filed ticket; a failure only warns. */
  async function notifyCreated(ticket: Ticket): Promise<void> {
    if (notifier === null) return;
    try {
      const ok = await notifier.notify(
        formatLine("created", {
          key: ticket.key,
          summary: ticket.summary,
          agent: "omega",
          url: ticket.issue?.url,
          ticketUrl: ticketUrl(ticket.key),
        }),
      );
      if (!ok) drainNotifyFailures(notifier);
    } catch (error) {
      warnMessage(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Finds the ticket's GitHub issue by its marker label, opening one when none
   * exists, and links the two both ways: a remote link on the Jira ticket and
   * a "GitHub issue" comment pointing at the issue. A found issue is assumed
   * to be linked already, so a restart adds no duplicates.
   */
  async function linkIssue(ticket: Ticket): Promise<void> {
    if (issues === null || ticket.issue !== undefined) return;
    const found = await issues.findIssueByMarker(ticket.marker);
    if (found) {
      ticket.issue = found;
      return;
    }
    const opened = await issues.openIssue({
      title: ticket.summary,
      body: issueBody(ticket.description, ticketUrl(ticket.key), ticket.marker),
      labels: [ISSUE_JOB_LABEL],
    });
    ticket.issue = opened;
    await client.remoteLink(ticket.key, opened.url, `GitHub issue #${opened.number}`);
    await client.addComment(ticket.key, `GitHub issue: ${opened.url}`);
  }

  /**
   * Runs one GitHub issue task on the shared issue chain, so issue writes for
   * different jobs never run at the same moment. The chain itself never
   * rejects; every caller sees its own task's result.
   */
  function issueWriteOnChain(task: () => Promise<void>): Promise<void> {
    const run = issueChain.then(task);
    issueChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Links a known ticket's GitHub issue, retrying on every event of its job
   * while the ticket still has none. At most MAX_LINK_TRIES tries per ticket
   * in total; a failure warns once per ticket with the error's method, path
   * and status — never a token — and never stops the event's own work.
   */
  async function ensureLinked(ticket: Ticket): Promise<void> {
    if (issues === null || ticket.issue !== undefined) return;
    const spent = linkTries.get(ticket.key) ?? 0;
    if (spent >= MAX_LINK_TRIES) return;
    linkTries.set(ticket.key, spent + 1);
    try {
      await issueWriteOnChain(() => linkIssue(ticket));
    } catch (error) {
      if (!linkWarned.has(ticket.key)) {
        linkWarned.add(ticket.key);
        warnMessage(error instanceof Error ? error.message : String(error));
      }
    }
  }

  /**
   * Finds the job's ticket by its label, creating it while the night still
   * has ticket room. Once the cap is reached, a job without a ticket gets
   * null and its event is ignored without a warning; a job whose ticket was
   * found or created keeps moving as before. The slot for a create is taken
   * before the call, so parallel chains cannot overspend the cap, and a
   * failed create gives its slot back.
   */
  async function ensureTicket(
    jobId: string,
    input: { summary: string; description: string; agentLabel: string },
  ): Promise<Ticket | null> {
    const known = tickets.get(jobId);
    if (known) return known;
    if (filedTickets >= maxTickets) return null;
    const label = jobTicketLabel(nightId, jobId);
    const found = await client.findIssueByLabel(label);
    if (found) {
      // A ticket found again by its label, on a resumed night, uses a slot too.
      filedTickets += 1;
      const ticket: Ticket = {
        key: found.key,
        labels: [...found.labels],
        status: found.status,
        summary: input.summary,
        marker: label,
        description: input.description,
      };
      tickets.set(jobId, ticket);
      return ticket;
    }
    // Another job's chain may have taken the night's last slot while the find ran.
    if (filedTickets >= maxTickets) return null;
    const labels = [CREW_LABEL, input.agentLabel, label];
    filedTickets += 1;
    let key: string;
    try {
      key = await client.createIssue({
        summary: input.summary,
        description: input.description,
        labels,
      });
    } catch (error) {
      filedTickets -= 1;
      throw error;
    }
    if (key === "") throw new Error(`Jira did not return an issue key for job ${jobId}`);
    const ticket: Ticket = {
      key,
      labels,
      status: "",
      summary: input.summary,
      marker: label,
      description: input.description,
    };
    tickets.set(jobId, ticket);
    // The created line carries the ticket's GitHub issue, so the link runs
    // first; a failed link still posts the line once, with the Jira link.
    await ensureLinked(ticket);
    await notifyCreated(ticket);
    await assignAgent(ticket, input.agentLabel);
    return ticket;
  }

  /**
   * Hands the ticket to the agent behind an agent-* label when the account
   * map carries one. A failing assign only warns once per agent name: the
   * labels and the moves of the night never depend on it.
   */
  async function assignAgent(ticket: Ticket, agentLabel: string): Promise<void> {
    const agentName = agentLabel.replace(/^agent-/, "");
    const accountId = agentAccounts[agentName];
    if (accountId === undefined) return;
    try {
      await client.assign(ticket.key, accountId);
    } catch (error) {
      if (!failedAssignments.has(agentName)) {
        failedAssignments.add(agentName);
        const message = error instanceof Error ? error.message : String(error);
        warnMessage(`Jira assign for agent ${agentName} failed: ${message}`);
      }
    }
  }

  /** Mirrors one real status move to chat and to the linked GitHub issue. */
  async function mirrorMove(ticket: Ticket, action: EventAction, status: string): Promise<void> {
    if (notifier !== null) {
      try {
        const ok = await notifier.notify(
          formatLine("moved", {
            key: ticket.key,
            summary: ticket.summary,
            status,
            agent: agentNameFor(action.agentLabel),
            url: ticket.issue?.url,
            ticketUrl: ticketUrl(ticket.key),
            commitUrl: commitUrlFor(action, patientRepoUrl),
            alreadyDone: action.alreadyDone,
          }),
        );
        if (!ok) drainNotifyFailures(notifier);
      } catch (error) {
        warnMessage(error instanceof Error ? error.message : String(error));
      }
    }
    if (issues === null || ticket.issue === undefined) return;
    const tracker: IssueTracker = issues;
    const number = ticket.issue.number;
    const text = moveText(status, action.agentLabel, action.comment);
    try {
      // The mirror writes run on the shared issue chain, one at a time.
      await issueWriteOnChain(async () => {
        if (status === STATUS_DONE || status === STATUS_NO_SAFE_FIX) {
          await tracker.close(number, text);
          return;
        }
        await tracker.comment(number, text);
        if (status === STATUS_NEEDS_HUMAN) {
          await tracker.label(number, ISSUE_NEEDS_HUMAN_LABEL);
        }
      });
    } catch (error) {
      warnMessage(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Adds one plain comment to the ticket's GitHub issue on the shared issue
   * chain, for events that comment without moving: a partly fixed job's
   * note. A closed issue still takes the comment; a failure only warns.
   */
  async function mirrorIssueComment(ticket: Ticket, text: string): Promise<void> {
    if (issues === null || ticket.issue === undefined) return;
    const tracker: IssueTracker = issues;
    const number = ticket.issue.number;
    try {
      await issueWriteOnChain(async () => {
        await tracker.comment(number, text);
      });
    } catch (error) {
      warnMessage(error instanceof Error ? error.message : String(error));
    }
  }

  /** Moves the ticket and hands it to the event's agent, then adds its comment. */
  async function moveAndRelabel(ticket: Ticket, action: EventAction): Promise<void> {
    /** The status name of a real move this event made; "" for no move or a repeat. */
    let movedStatus = "";
    if (action.status !== undefined) {
      // A found ticket carries Jira's own spelling, so a repeat compares
      // ignoring case. A repeat skips the transition — a board without a self
      // transition would answer "no such status" — but still relabels, reassigns
      // and comments below.
      const isRepeat = ticket.status.toLowerCase() === action.status.toLowerCase();
      if (!isRepeat) {
        const moved = await client.transitionTo(ticket.key, action.status);
        if (moved) {
          movedStatus = action.status;
          ticket.status = action.status;
        } else {
          // The board has no such status: say so on the ticket instead.
          await client.addComment(ticket.key, cutComment(`Status: ${action.status}`));
          if (!missingStatuses.has(action.status)) {
            missingStatuses.add(action.status);
            warnMessage(`Jira board has no status "${action.status}"`);
          }
        }
      }
      const labels = withAgentLabel(ticket.labels, action.agentLabel);
      if (!sameLabels(labels, ticket.labels)) {
        await client.setLabels(ticket.key, labels);
        ticket.labels = labels;
        await assignAgent(ticket, action.agentLabel);
      }
    }
    if (action.comment !== undefined) {
      const cut = cutComment(action.comment);
      await client.addComment(ticket.key, cut);
      if (action.issueComment === true) {
        await mirrorIssueComment(ticket, cut);
      }
    }
    if (movedStatus !== "") {
      await mirrorMove(ticket, action, movedStatus);
    }
  }

  return {
    async onEvent(event: LogEvent): Promise<void> {
      if (event.event.startsWith("jira.")) return Promise.resolve();
      // A restarted leg opens its stream with night.resumed, so the night id
      // comes from both opening events.
      if (event.event === "night.started" || event.event === "night.resumed") {
        const runId = detailString(event.detail, "runId");
        if (runId !== "") nightId = runId;
        return Promise.resolve();
      }
      if (nightId === "") return Promise.resolve();
      if (event.event === "planner.plan") {
        const jobs = planJobs(event.detail);
        for (const job of jobs) planned.set(job.id, job);
        const runs = jobs.map((job) =>
          enqueue(job.id, async () => {
            const ticket = await ensureTicket(job.id, {
              summary: ticketSummary(job),
              description: ticketDescription(job, nightId),
              agentLabel: AGENT_OMEGA,
            });
            if (ticket !== null) await ensureLinked(ticket);
          }),
        );
        await Promise.all(runs);
        return Promise.resolve();
      }
      const jobId = event.job;
      if (jobId === undefined || jobId === "") return Promise.resolve();
      const action = actionFor(event);
      if (action === null) return Promise.resolve();
      return enqueue(jobId, async () => {
        const plannedJob = planned.get(jobId);
        const eventTitle = detailString(event.detail, "title");
        const job = {
          id: jobId,
          title: eventTitle === "" ? (plannedJob?.title ?? "") : eventTitle,
          concern: plannedJob?.concern ?? "",
          doneCondition: plannedJob?.doneCondition ?? "",
        };
        const ticket = await ensureTicket(jobId, {
          summary: ticketSummary(job),
          description: ticketDescription(job, nightId),
          agentLabel: action.agentLabel,
        });
        if (ticket === null) return;
        await ensureLinked(ticket);
        await moveAndRelabel(ticket, action);
      });
    },
  };
}
