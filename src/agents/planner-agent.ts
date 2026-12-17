import { agent, tool } from "@future-agi/omega-sdk";
import type { JsonObject, JsonValue } from "@future-agi/omega-core";
import {
  buildPlan,
  CONCERN_ORDER,
  PLAN_JOB_CAP,
  planJobs,
  PLANNER_JOB,
  type Job,
  type OmegaAgentRunner,
  type OpenIssue,
  type Plan,
} from "./planner.js";
import type { PatientVitals } from "./triage.js";

/**
 * The Planner as an Omega agent (docs/UPGRADE.md section 2): an agent with one
 * read-only tool, `read_vitals`, orders the candidate jobs the deterministic
 * planner derives from the vitals. Its output is parsed, validated against the
 * same rules the deterministic planner uses, and any job that breaks a rule is
 * dropped with the reason recorded. When the agent cannot produce a usable
 * plan (no runner, no valid JSON, no surviving job), the deterministic planner
 * from src/agents/planner.ts runs instead, and the result records which path
 * ran and why.
 *
 * The tool only reads the data the caller passed in: no commands, no network.
 */

/** The path a plan took: the Omega agent, or the deterministic fallback. */
export type PlannerPath = "agent" | "fallback";

/** One model job rejected by validation, and why it was dropped. */
export interface DroppedJob {
  /** Position of the entry in the model's JSON array. */
  index: number;
  /** The rule the entry broke. */
  reason: string;
}

/** What planJobsWithAgent produced, and which path ran. */
export interface PlannerAgentResult {
  /** The ordered plan: agent jobs when they survived validation, else the deterministic plan. */
  plan: Plan;
  /** Which path ran. */
  path: PlannerPath;
  /** Why this path ran. */
  reason: string;
  /** Jobs the model returned that validation dropped (empty when the agent never produced output). */
  droppedJobs: DroppedJob[];
}

/** The data planJobsWithAgent plans from. */
export interface PlannerAgentInput {
  vitals: PatientVitals;
  openIssues?: readonly OpenIssue[];
}

/** Options for planJobsWithAgent; the Omega runner is injected for tests. */
export interface PlannerAgentOptions {
  runAgent?: OmegaAgentRunner;
}

/** The system prompt the Planner agent runs under. */
export const PLANNER_SYSTEM_PROMPT = [
  "You order repair jobs for a deprecated npm library.",
  "Return only a JSON array of job objects with fields id, kind, title, and priority.",
  "Never invent job ids that are not in the vitals.",
  "Never include a job that touches .github/, tirion/ or docs/.",
].join("\n");

/** The read-only tool's name. */
export const READ_VITALS_TOOL_NAME = "read_vitals";

/** The Planner agent's stable id. */
export const PLANNER_AGENT_ID = "planner";

/** What the read_vitals tool returns: only data the caller passed in. */
export interface ReadVitalsPayload {
  /** The Triage vitals. */
  vitals: PatientVitals;
  /** The open SonarQube issues already collected by the Triage step (vitals.sonar). */
  sonarIssues: PatientVitals["sonar"];
  /** The patient's open tracker issues, when any were handed in. */
  openIssues: readonly OpenIssue[];
}

/**
 * Builds the Planner's one tool, `read_vitals`. It takes no arguments and
 * closes over the vitals the caller passed in; its execute only serializes
 * that data, so it never runs a command or touches the network.
 */
export function createReadVitalsTool(input: PlannerAgentInput) {
  const openIssues = input.openIssues ?? [];
  const payload: ReadVitalsPayload = {
    vitals: input.vitals,
    sonarIssues: input.vitals.sonar,
    openIssues,
  };
  return tool({
    name: READ_VITALS_TOOL_NAME,
    description:
      "Read the Triage vitals and the open SonarQube issues already collected by the Triage step. Takes no arguments.",
    execute: () => JSON.parse(JSON.stringify(payload)) as JsonObject,
  });
}

/**
 * Builds the Planner agent: the ordering system prompt plus the read_vitals
 * tool. Nothing is registered or run; pass the result to the injected runner.
 */
export function createPlannerAgent(input: PlannerAgentInput) {
  return agent({
    id: PLANNER_AGENT_ID,
    name: "Planner",
    instructions: PLANNER_SYSTEM_PROMPT,
    tools: [createReadVitalsTool(input)],
  });
}

/** The user turn: the candidate jobs derived from the vitals, to be ordered. */
function plannerUserPrompt(candidates: Plan): string {
  const list = candidates.jobs.map((job) => ({ id: job.id, kind: job.concern, title: job.title }));
  return [
    "Call read_vitals for the patient's vitals and the SonarQube issues Triage collected,",
    "then order these candidate jobs for tonight. Return only the JSON array:",
    JSON.stringify(list, null, 2),
  ].join("\n");
}

/** The run output's content as plain text (string, or the text parts of a content array). */
function contentText(content: Pick<import("@future-agi/omega-sdk").RunOutput, "content">["content"] | undefined): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        typeof part === "object" && part !== null && "text" in part && typeof (part as { text?: unknown }).text === "string"
          ? (part as { text: string }).text
          : "",
      )
      .join("");
  }
  return "";
}

/** Strips markdown code fences the model may have wrapped its array in. */
function stripFences(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) {
    return trimmed;
  }
  const lines = trimmed.split("\n");
  if (lines.length >= 2 && lines[lines.length - 1]?.trim() === "```") {
    lines.pop();
  }
  return lines
    .slice(1)
    .join("\n")
    .trim();
}

/** The first reason the entry breaks a planner rule, or undefined when it is valid. */
function invalidJobReason(
  entry: unknown,
  candidatesById: ReadonlyMap<string, Job>,
  takenIds: ReadonlySet<string>,
): string | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
    return "entry is not a job object";
  }
  const job = entry as Record<string, unknown>;
  const id = job.id;
  if (typeof id !== "string") {
    return "job has no string id";
  }
  const candidate = candidatesById.get(id);
  if (candidate === undefined) {
    return `unknown job id "${id}"`;
  }
  if (takenIds.has(id)) {
    return `duplicate job id "${id}"`;
  }
  const kind = job.kind;
  if (typeof kind !== "string") {
    return `job "${id}" has no string kind`;
  }
  if (!CONCERN_ORDER.includes(kind as (typeof CONCERN_ORDER)[number])) {
    return `job "${id}" has unknown kind "${kind}"`;
  }
  if (kind !== candidate.concern) {
    return `job "${id}" kind "${kind}" does not match the candidate concern "${candidate.concern}"`;
  }
  const title = job.title;
  if (typeof title !== "string" || title.trim() === "") {
    return `job "${id}" has no title`;
  }
  const lowered = title.toLowerCase();
  if (lowered.includes(".github/") || lowered.includes("tirion/") || lowered.includes("docs/")) {
    return `job "${id}" touches a forbidden path (.github/, tirion/ or docs/)`;
  }
  const priority = job.priority;
  if (typeof priority !== "number" || !Number.isFinite(priority)) {
    return `job "${id}" has no finite priority`;
  }
  return undefined;
}

/**
 * Keeps the entries that obey the deterministic planner's rules, in priority
 * order (ties keep the model's order). The returned jobs are the candidate
 * jobs themselves, so the night's ids, concerns, titles, done conditions,
 * branches and Tirion prompts stay exactly the deterministic ones.
 */
function selectModelJobs(
  entries: readonly unknown[],
  candidates: Plan,
): { jobs: Job[]; dropped: DroppedJob[] } {
  const candidatesById = new Map(candidates.jobs.map((job) => [job.id, job]));
  const dropped: DroppedJob[] = [];
  const kept: Array<{ job: Job; priority: number; index: number }> = [];
  for (const [index, entry] of entries.entries()) {
    const reason = invalidJobReason(entry, candidatesById, new Set(kept.map((item) => item.job.id)));
    if (reason !== undefined) {
      dropped.push({ index, reason });
      continue;
    }
    // invalidJobReason already proved the id maps to a candidate.
    const candidate = candidatesById.get((entry as { id: string }).id)!;
    kept.push({ job: candidate, priority: (entry as { priority: number }).priority, index });
  }
  const jobs = kept
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, PLAN_JOB_CAP)
    .map((item) => item.job);
  return { jobs, dropped };
}

/**
 * Plans the night with the Omega Planner agent, falling back to the
 * deterministic planner when the agent cannot produce a usable plan. The
 * result records which path ran (agent or fallback) and why.
 */
export async function planJobsWithAgent(
  input: PlannerAgentInput,
  options: PlannerAgentOptions = {},
): Promise<PlannerAgentResult> {
  const openIssues = input.openIssues ?? [];
  const candidates = planJobs(input.vitals, openIssues);
  const fallback = (reason: string, droppedJobs: DroppedJob[] = []): PlannerAgentResult => ({
    plan: candidates,
    path: "fallback",
    reason,
    droppedJobs,
  });

  const runner = options.runAgent;
  if (runner === undefined) {
    return fallback("no model runner provided");
  }

  let output: Pick<import("@future-agi/omega-sdk").RunOutput, "content"> | undefined;
  try {
    output = await runner(createPlannerAgent({ vitals: input.vitals, openIssues }), plannerUserPrompt(candidates));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fallback(`model runner failed: ${message}`);
  }

  const text = stripFences(contentText(output?.content));
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fallback("model output was not valid JSON");
  }
  if (!Array.isArray(parsed)) {
    return fallback("model output was not a JSON array");
  }

  const { jobs, dropped } = selectModelJobs(parsed as unknown[], candidates);
  if (jobs.length === 0) {
    return fallback(`no job survived validation (${dropped.length} dropped)`, dropped);
  }

  return {
    plan: {
      jobs,
      totalFindings: candidates.totalFindings,
      droppedCount: Math.max(0, candidates.totalFindings - jobs.length),
    },
    path: "agent",
    reason: "model plan accepted",
    droppedJobs: dropped,
  };
}

/** The planner mode PLANNER_MODE selects: the Omega agent, or the deterministic planner. */
export type PlannerMode = "agent" | "deterministic";

/** The resolved planner mode, and why it was chosen. */
export interface ResolvedPlannerMode {
  mode: PlannerMode;
  reason: string;
}

/**
 * Resolves PLANNER_MODE: "agent" (the default when NVIDIA_API_KEY is set) or
 * "deterministic". An unknown value falls back to the same default as an
 * unset variable, with the reason saying so.
 */
export function resolvePlannerMode(env: NodeJS.ProcessEnv = {}): ResolvedPlannerMode {
  const raw = env.PLANNER_MODE?.trim().toLowerCase() ?? "";
  if (raw === "agent") {
    return { mode: "agent", reason: "PLANNER_MODE=agent" };
  }
  if (raw === "deterministic") {
    return { mode: "deterministic", reason: "PLANNER_MODE=deterministic" };
  }
  const hasKey = (env.NVIDIA_API_KEY ?? "").trim() !== "";
  if (raw !== "") {
    return hasKey
      ? { mode: "agent", reason: `PLANNER_MODE=${raw} is not a mode; defaulting to agent` }
      : { mode: "deterministic", reason: `PLANNER_MODE=${raw} is not a mode and NVIDIA_API_KEY is not set` };
  }
  return hasKey
    ? { mode: "agent", reason: "NVIDIA_API_KEY is set" }
    : { mode: "deterministic", reason: "NVIDIA_API_KEY is not set" };
}

/**
 * The real Omega runner, loaded lazily so deterministic nights never load the
 * SDK's runtime. Returns the `runAgent` function behind the seam type.
 */
export async function omegaRunner(): Promise<OmegaAgentRunner> {
  const sdk = await import("@future-agi/omega-sdk");
  return (agentDefinition, input) => sdk.runAgent(agentDefinition, input);
}

/**
 * The night's planner step: resolves PLANNER_MODE, runs the agent planner or
 * the deterministic one, and logs the planner path to the JSONL log. The
 * checkpointing of the plan step stays with the deterministic buildPlan and
 * the night runner's own plan step.
 */
export async function planJobsWithMode(options: import("./planner.js").BuildPlanOptions): Promise<Plan> {
  const { mode, reason } = resolvePlannerMode(options.env ?? {});
  if (mode === "deterministic") {
    await options.logger?.log({
      agent: PLANNER_JOB,
      event: "planner.path",
      detail: { mode, path: "fallback", reason },
    });
    return buildPlan(options);
  }

  let result: PlannerAgentResult;
  try {
    const runner = options.plannerRunner ?? (await omegaRunner());
    result = await planJobsWithAgent(
      { vitals: options.vitals, openIssues: options.openIssues },
      { runAgent: runner },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result = {
      plan: planJobs(options.vitals, options.openIssues ?? []),
      path: "fallback",
      reason: `omega runner unavailable: ${message}`,
      droppedJobs: [],
    };
  }
  await options.logger?.log({
    agent: PLANNER_JOB,
    event: "planner.path",
    detail: { mode, path: result.path, reason: result.reason, droppedJobs: result.droppedJobs },
  });
  return result.plan;
}

/** The JSON value type re-exported for the tool payload's typing. */
export type { JsonValue };
