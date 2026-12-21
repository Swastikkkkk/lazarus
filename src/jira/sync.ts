/**
 * Turns night log events into Jira tickets.
 *
 * createJiraSync wires a LogEvent stream to a JiraClient: every job of a
 * night gets one ticket, found again by its "lz-<night>-<job>" label so a
 * resumed night never makes a duplicate. The work an event queues runs on
 * one promise chain per job, so calls for one ticket always run in order,
 * and onEvent returns that chain so callers and tests can await it.
 *
 * onEvent never throws: a failing Jira call abandons the rest of that
 * event's work and its message goes to warn instead. Events named
 * "jira.*" are ignored, so the sync's own writes can never loop back.
 */

import type { LogEvent } from "../log/jsonl-logger.js";
import type { JiraClient } from "./client.js";
import { ticketDescription, ticketSummary } from "./titles.js";

/** The label every night-crew ticket carries. */
const CREW_LABEL = "lazarus";

/** Longest comment text sent to Jira. */
const COMMENT_MAX_LENGTH = 300;

/** Agent labels, one per crew role. */
const AGENT_OMEGA = "agent-omega";
const AGENT_TIRION = "agent-tirion";
const AGENT_SONARQUBE = "agent-sonarqube";
const AGENT_HUMAN = "agent-human";

/** The crew role names behind the agent-* labels: omega, tirion, sonarqube, human. */
const AGENT_NAMES = [AGENT_OMEGA, AGENT_TIRION, AGENT_SONARQUBE, AGENT_HUMAN].map((label) =>
  label.replace(/^agent-/, ""),
);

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

/** One ticket this sync owns, with the labels it believes the issue has. */
interface Ticket {
  key: string;
  labels: string[];
}

/** What one job event does to its ticket. */
interface EventAction {
  /** The agent-* label of the role this event belongs to. */
  agentLabel: string;
  /** The status to move the ticket to; undefined leaves the status alone. */
  status?: string;
  /** The comment to add, before cutting. */
  comment?: string;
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

/** Cuts a comment to its first line and to 300 characters. */
function cutComment(text: string): string {
  return shortenPaths(text).split("\n")[0].slice(0, COMMENT_MAX_LENGTH);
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

/** Maps one job event to what it does to its ticket; null for events to ignore. */
function actionFor(event: LogEvent): EventAction | null {
  switch (event.event) {
    case "job.started":
    case "surgeon.started":
      return { agentLabel: AGENT_TIRION, status: "In Progress" };
    case "tests.result":
    case "gate.result":
      return { agentLabel: AGENT_SONARQUBE, status: "Gate" };
    case "job.merged":
      return { agentLabel: AGENT_OMEGA, status: "Done", comment: `Merged: ${mergeSha(event.detail)}` };
    case "job.already_done":
      return { agentLabel: AGENT_OMEGA, status: "Done", comment: "Already done" };
    case "job.no_safe_fix":
      return { agentLabel: AGENT_OMEGA, status: "No safe fix", comment: detailString(event.detail, "reason") };
    case "job.needs_human":
      return { agentLabel: AGENT_HUMAN, status: "Needs a person", comment: detailFirstReason(event.detail) };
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
  /** The night id from night.started; job events before it are ignored. */
  let nightId = "";
  /** One ticket per job id, found or created on first contact. */
  const tickets = new Map<string, Ticket>();
  /** The plan's jobs by id, so a late job event can take concern and done condition. */
  const planned = new Map<string, PlanJob>();
  /** Status names the board already lacked; each is warned about once. */
  const missingStatuses = new Set<string>();
  /** Agent names whose assign already failed; each is warned about once. */
  const failedAssignments = new Set<string>();
  /** One promise chain per job: calls for one ticket run in order. */
  const chains = new Map<string, Promise<void>>();

  /** Reports a failure through warn; warn itself must never break the chain. */
  function warnMessage(message: string): void {
    try {
      warn(message);
    } catch {
      // A broken warn must not take the night down; the chain moves on.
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

  /** Finds the job's ticket by its label, creating it when the night never made one. */
  async function ensureTicket(
    jobId: string,
    input: { summary: string; description: string; agentLabel: string },
  ): Promise<Ticket> {
    const known = tickets.get(jobId);
    if (known) return known;
    const label = jobTicketLabel(nightId, jobId);
    const found = await client.findIssueByLabel(label);
    if (found) {
      const ticket: Ticket = { key: found.key, labels: [...found.labels] };
      tickets.set(jobId, ticket);
      return ticket;
    }
    const labels = [CREW_LABEL, input.agentLabel, label];
    const key = await client.createIssue({
      summary: input.summary,
      description: input.description,
      labels,
    });
    if (key === "") throw new Error(`Jira did not return an issue key for job ${jobId}`);
    const ticket: Ticket = { key, labels };
    tickets.set(jobId, ticket);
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

  /** Moves the ticket and hands it to the event's agent, then adds its comment. */
  async function moveAndRelabel(ticket: Ticket, action: EventAction): Promise<void> {
    if (action.status !== undefined) {
      const moved = await client.transitionTo(ticket.key, action.status);
      if (!moved) {
        // The board has no such status: say so on the ticket instead.
        await client.addComment(ticket.key, cutComment(`Status: ${action.status}`));
        if (!missingStatuses.has(action.status)) {
          missingStatuses.add(action.status);
          warnMessage(`Jira board has no status "${action.status}"`);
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
      await client.addComment(ticket.key, cutComment(action.comment));
    }
  }

  return {
    async onEvent(event: LogEvent): Promise<void> {
      if (event.event.startsWith("jira.")) return Promise.resolve();
      if (event.event === "night.started") {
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
            await ensureTicket(job.id, {
              summary: ticketSummary(job),
              description: ticketDescription(job, nightId),
              agentLabel: AGENT_OMEGA,
            });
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
        await moveAndRelabel(ticket, action);
      });
    },
  };
}
