import { agent, tool } from "@future-agi/omega-sdk";
import type { JsonObject, JsonValue, ModelProvider } from "@future-agi/omega-core";
import type { OmegaAgent } from "@future-agi/omega-sdk";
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
export type { OmegaAgentRunner };
import type { PatientVitals } from "./triage.js";
import { tracedCall } from "../tracing.js";
import path from "node:path";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import { readLessons, type Lesson } from "../memory/lessons.js";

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
 *
 * Priority is an integer where 1 runs first. Example job object:
 * {"id":"J01","kind":"build","title":"...","priority":1}
 * When priority is missing or does not parse to a finite number, the entry's
 * 1-based position in the model's array is used instead.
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
  /** The trace id of the Planner's traced agent run; null when no traced run produced one. */
  traceId: string | null;
  /** How many priorities were filled from the entry's 1-based position in the model's array. */
  filledFromPosition: number;
}

/** The data planJobsWithAgent plans from. */
export interface PlannerAgentInput {
  vitals: PatientVitals;
  openIssues?: readonly OpenIssue[];
  /** The newest lessons read_vitals carries; planJobsWithAgent fills these from disk. */
  lessons?: readonly LessonBrief[];
}

/** Options for planJobsWithAgent; the Omega runner is injected for tests. */
export interface PlannerAgentOptions {
  runAgent?: OmegaAgentRunner;
  /** Environment for LAZARUS_STATE_DIR (where lessons.json lives). Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Overrides the lessons directory outright; tests point it at a temp dir. */
  lessonsStateDir?: string;
  /** Logs the planner.lessons event when given. */
  logger?: JsonlLogger;
}

/** The lesson fields the read_vitals payload shows: enough to order, no night internals. */
export interface LessonBrief {
  jobId: string;
  kind: string;
  stage: string;
  reasons: string[];
}

/** The system prompt the Planner agent runs under. */
export const PLANNER_SYSTEM_PROMPT = [
  "You order repair jobs for a deprecated npm library.",
  "Return only a JSON array of job objects with fields id, kind, title, and priority.",
  "Priority is an integer where 1 runs first. Example: {\"id\":\"J01\",\"kind\":\"build\",\"title\":\"...\",\"priority\":1}",
  "Never invent job ids that are not in the vitals.",
  "Never include a job that touches .github/, tirion/ or docs/.",
  "Put jobs whose kind failed at the same stage in the last two nights after the others, and say so in the reason.",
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
  /** The newest lessons from previous nights, newest first (empty when none read). */
  lessons: LessonBrief[];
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
    lessons: (input.lessons ?? []).map((lesson) => ({
      jobId: lesson.jobId,
      kind: lesson.kind,
      stage: lesson.stage,
      reasons: lesson.reasons,
    })),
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

/**
 * How many candidate jobs the Planner agent's prompt lists. The rest keep the
 * deterministic rule order after the model's jobs; the model never sees them.
 */
export const MAX_PROMPT_CANDIDATES = 20;

/** The user turn: the candidate jobs derived from the vitals, to be ordered. */
function plannerUserPrompt(candidates: Plan): string {
  const shown = candidates.jobs.slice(0, MAX_PROMPT_CANDIDATES);
  const list = shown.map((job) => ({ id: job.id, kind: job.concern, title: job.title }));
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

/**
 * The JSON array the reply carries when the model wrapped it in a code
 * fence or added prose around it: the fence's contents when the reply has
 * a fence, otherwise the text from the first `[` to the last `]`. Undefined
 * when the reply carries neither, so nothing parses but the reply itself.
 */
function extractJsonArray(text: string): string | undefined {
  const open = text.indexOf("```");
  if (open !== -1) {
    const lineEnd = text.indexOf("\n", open);
    if (lineEnd === -1) {
      return undefined;
    }
    const close = text.indexOf("```", lineEnd + 1);
    return (close === -1 ? text.slice(lineEnd + 1) : text.slice(lineEnd + 1, close)).trim();
  }
  const start = text.indexOf("[");
  const end = text.lastIndexOf("]");
  return start !== -1 && end > start ? text.slice(start, end + 1) : undefined;
}

/** The fallback reason when the reply does not parse: its first 200 characters, when any. */
function invalidJsonReason(reply: string): string {
  const snippet = reply.trim().slice(0, 200);
  return snippet === "" ? "model output was not valid JSON" : `model output was not valid JSON: ${snippet}`;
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
  if (typeof priority === "number") {
    if (!Number.isFinite(priority)) {
      return `job "${id}" has no finite priority`;
    }
  } else if (typeof priority === "string") {
    const parsed = Number(priority);
    if (!Number.isFinite(parsed)) {
      return `job "${id}" has no finite priority`;
    }
  } else if (priority !== undefined) {
    // priority was provided but is not a number or string (e.g., null, boolean)
    return `job "${id}" has no finite priority`;
  }
  // missing priority (undefined) is valid - selectModelJobs will use 1-based position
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
): { jobs: Job[]; dropped: DroppedJob[]; filledFromPosition: number } {
  const candidatesById = new Map(candidates.jobs.map((job) => [job.id, job]));
  const dropped: DroppedJob[] = [];
  const kept: Array<{ job: Job; priority: number; index: number }> = [];
  let filledFromPosition = 0;
  for (const [index, entry] of entries.entries()) {
    const reason = invalidJobReason(entry, candidatesById, new Set(kept.map((item) => item.job.id)));
    if (reason !== undefined) {
      dropped.push({ index, reason });
      continue;
    }
    // invalidJobReason already proved the id maps to a candidate.
    const candidate = candidatesById.get((entry as { id: string }).id)!;
    const entryObj = entry as { priority?: unknown };
    let priority: number;
    if (typeof entryObj.priority === "number" && Number.isFinite(entryObj.priority)) {
      priority = entryObj.priority;
    } else if (typeof entryObj.priority === "string" && Number.isFinite(Number(entryObj.priority))) {
      priority = Number(entryObj.priority);
    } else {
      priority = index + 1;
      filledFromPosition++;
    }
    kept.push({ job: candidate, priority, index });
  }
  const jobs = kept
    .sort((a, b) => coverageRank(a.job) - coverageRank(b.job) || a.priority - b.priority || a.index - b.index)
    .slice(0, PLAN_JOB_CAP)
    .map((item) => item.job);
  return { jobs, dropped, filledFromPosition };
}

/**
 * The coverage rank in the model's ordering: 0 for every other concern, 1 for
 * coverage, so coverage jobs sort last whatever priority the model gives them.
 */
function coverageRank(job: Job): number {
  return job.concern === "coverage" ? 1 : 0;
}

/** Where the planner reads lessons from: the explicit dir, LAZARUS_STATE_DIR, or runs/state. */
function lessonsStateDir(options: PlannerAgentOptions): string {
  if (options.lessonsStateDir !== undefined) {
    return options.lessonsStateDir;
  }
  const configured = ((options.env ?? process.env).LAZARUS_STATE_DIR ?? "").trim();
  return configured === "" ? path.join("runs", "state") : configured;
}

/** The 20 newest lessons; an unreadable ledger means no lessons, not a failed plan. */
async function readRecentLessons(stateDir: string): Promise<Lesson[]> {
  try {
    return await readLessons(20, { stateDir });
  } catch {
    return [];
  }
}

function lessonBrief(lesson: Lesson): LessonBrief {
  return { jobId: lesson.jobId, kind: lesson.kind, stage: lesson.stage, reasons: lesson.reasons };
}

/** The kinds with two or more lessons at one stage: in the fallback plan their jobs go last. */
function demotedKinds(lessons: readonly Lesson[]): ReadonlySet<string> {
  const seen = new Map<string, number>();
  const demoted = new Set<string>();
  for (const lesson of lessons) {
    const key = `${lesson.kind}\u0000${lesson.stage}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count >= 2) {
      demoted.add(lesson.kind);
    }
  }
  return demoted;
}

/**
 * Plans the night with the Omega Planner agent, falling back to the
 * deterministic planner when the agent cannot produce a usable plan. The
 * result records which path ran (agent or fallback) and why. The newest
 * lessons ride in the read_vitals payload, jobs whose kind failed at the same
 * stage twice go last in the fallback plan, and one planner.lessons event
 * records what the planner saw and demoted.
 */
export async function planJobsWithAgent(
  input: PlannerAgentInput,
  options: PlannerAgentOptions = {},
): Promise<PlannerAgentResult> {
  const lessons = await readRecentLessons(lessonsStateDir(options));
  const result = await orderJobs(input, options, lessons);
  const kinds = demotedKinds(lessons);
  const demoted =
    result.path === "fallback"
      ? result.plan.jobs.filter((job) => kinds.has(job.concern)).map((job) => job.id)
      : [];
  await options.logger?.log({
    agent: PLANNER_JOB,
    event: "planner.lessons",
    detail: { count: lessons.length, demoted },
  });
  return result;
}

/** The agent ordering with the lessons already read; the fallback plan demotes repeated failure kinds. */
async function orderJobs(
  input: PlannerAgentInput,
  options: PlannerAgentOptions,
  lessons: readonly Lesson[],
): Promise<PlannerAgentResult> {
  const openIssues = input.openIssues ?? [];
  const candidates = planJobs(input.vitals, openIssues);
  const kinds = demotedKinds(lessons);
  const fallbackPlan: Plan =
    kinds.size === 0
      ? candidates
      : {
          jobs: [
            ...candidates.jobs.filter((job) => !kinds.has(job.concern)),
            ...candidates.jobs.filter((job) => kinds.has(job.concern)),
          ],
          totalFindings: candidates.totalFindings,
          droppedCount: candidates.droppedCount,
          noSafeFix: candidates.noSafeFix,
          skippedNoSafeFix: candidates.skippedNoSafeFix,
        };
  const fallback = (
    reason: string,
    droppedJobs: DroppedJob[] = [],
    traceId: string | null = null,
  ): PlannerAgentResult => ({
    plan: fallbackPlan,
    path: "fallback",
    reason,
    droppedJobs,
    traceId,
    filledFromPosition: 0,
  });

  const runner = options.runAgent;
  if (runner === undefined) {
    return fallback("no model runner provided");
  }

  let output: Awaited<ReturnType<OmegaAgentRunner>> | undefined;
  let traceId: string | null = null;
  try {
    const call = await tracedCall("planner.agent", () =>
      runner(
        createPlannerAgent({ vitals: input.vitals, openIssues, lessons: lessons.map(lessonBrief) }),
        plannerUserPrompt(candidates),
      ),
    );
    output = call.value;
    // runAgent's RunOutput already carries a traceId; use it where it exists.
    traceId = output?.traceId ?? call.traceId;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fallback(`model runner failed: ${message}`);
  }

  const reply = contentText(output?.content);
  const text = stripFences(reply.trim());
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The model may wrap the array in a code fence or add text around it:
    // try the array extracted from the reply before giving up on it.
    const extracted = extractJsonArray(reply.trim());
    if (extracted === undefined || extracted === text) {
      return fallback(invalidJsonReason(reply));
    }
    try {
      parsed = JSON.parse(extracted);
    } catch {
      return fallback(invalidJsonReason(reply));
    }
  }
  if (!Array.isArray(parsed)) {
    return fallback("model output was not a JSON array");
  }

  const { jobs, dropped, filledFromPosition } = selectModelJobs(parsed as unknown[], candidates);
  if (jobs.length === 0) {
    return fallback(`no job survived validation (${dropped.length} dropped)`, dropped, traceId);
  }

  // The model only saw the first MAX_PROMPT_CANDIDATES candidates: the rest
  // keep the rule order after the model's jobs. Coverage jobs run last of all,
  // whatever priority the model gave them.
  const orderedIds = new Set(jobs.map((job) => job.id));
  const shownIds = new Set(candidates.jobs.slice(0, MAX_PROMPT_CANDIDATES).map((job) => job.id));
  const rest = candidates.jobs.filter((job) => !orderedIds.has(job.id) && !shownIds.has(job.id));
  const ordered = [
    ...jobs.filter((job) => coverageRank(job) === 0),
    ...rest.filter((job) => coverageRank(job) === 0),
    ...jobs.filter((job) => coverageRank(job) === 1),
    ...rest.filter((job) => coverageRank(job) === 1),
  ].slice(0, PLAN_JOB_CAP);

  return {
    plan: {
      jobs: ordered,
      totalFindings: candidates.totalFindings,
      droppedCount: Math.max(0, candidates.totalFindings - ordered.length),
      noSafeFix: candidates.noSafeFix,
      skippedNoSafeFix: candidates.skippedNoSafeFix,
    },
    path: "agent",
    reason: "model plan accepted",
    droppedJobs: dropped,
    traceId,
    filledFromPosition,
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

/** The default OpenAI-compatible endpoint the Planner's model is served from. */
export const DEFAULT_AGENT_BASE_URL = "https://integrate.api.nvidia.com/v1";

/** The default model id the Planner asks for when LAZARUS_AGENT_MODEL is unset. */
export const DEFAULT_AGENT_MODEL = "z-ai/glm-5.3-flash";

/** The provider id the Planner's agent names once the real runner built the provider. */
export const PLANNER_PROVIDER_ID = "nvidia-planner";

/** The Planner's model provider, resolved from the environment. */
export interface AgentModelConfig {
  /** The OpenAI-compatible base URL; requests go to `<baseUrl>/chat/completions`. */
  readonly baseUrl: string;
  /** The model id the provider sends in every request. */
  readonly model: string;
  /** The bearer key, sent only in the request's Authorization header; never log or store it. */
  readonly apiKey: string;
}

/**
 * Resolves the Planner's model provider from the environment: the base URL
 * from LAZARUS_AGENT_BASE_URL (NVIDIA's endpoint by default), the model id
 * from LAZARUS_AGENT_MODEL, the key from NVIDIA_API_KEY. Undefined when the
 * key is missing, so the caller keeps the deterministic fallback.
 */
export function resolveAgentModelConfig(env: NodeJS.ProcessEnv = {}): AgentModelConfig | undefined {
  const apiKey = (env.NVIDIA_API_KEY ?? "").trim();
  if (apiKey === "") {
    return undefined;
  }
  const baseUrl = (env.LAZARUS_AGENT_BASE_URL ?? "").trim() || DEFAULT_AGENT_BASE_URL;
  const model = (env.LAZARUS_AGENT_MODEL ?? "").trim() || DEFAULT_AGENT_MODEL;
  return { baseUrl, model, apiKey };
}

/** The agent with its model set to the provider that serves it. */
function withPlannerModel(agentDefinition: OmegaAgent, model: string): OmegaAgent {
  return { ...agentDefinition, spec: { ...agentDefinition.spec, model } };
}

/** Options for {@link omegaRunner}; `fetch` replaces the provider's fetch so tests never hit the network. */
export interface OmegaRunnerOptions {
  readonly fetch?: typeof fetch;
}

/**
 * The real Omega runner, loaded lazily so deterministic nights never load the
 * SDK's runtime. It builds the Planner's model provider from the environment
 * (NVIDIA's OpenAI-compatible endpoint by default) and runs the agent on it:
 * the agent's model names the provider, and the provider reaches runAgent
 * through its `providers` option. Throws when NVIDIA_API_KEY is missing, so
 * planJobsWithMode falls back to the deterministic planner.
 */
export async function omegaRunner(
  env: NodeJS.ProcessEnv = process.env,
  options: OmegaRunnerOptions = {},
): Promise<OmegaAgentRunner> {
  const config = resolveAgentModelConfig(env);
  if (config === undefined) {
    throw new Error("NVIDIA_API_KEY is not set; the agent planner has no model provider");
  }
  const sdk = await import("@future-agi/omega-sdk");
  const core = await import("@future-agi/omega-core");
  const provider: ModelProvider = core.chatCompletionsModel({
    id: PLANNER_PROVIDER_ID,
    model: config.model,
    baseUrl: config.baseUrl,
    apiKey: config.apiKey,
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
  });
  return (agentDefinition, input) =>
    sdk.runAgent(withPlannerModel(agentDefinition, provider.id), input, { providers: [provider] });
}

/** Options for planJobsWithMode: an optional runner factory for tests. */
export interface PlanJobsWithModeDeps {
  /** Factory that builds the Omega agent runner from an environment. Defaults to omegaRunner. */
  runnerFor?: (env: NodeJS.ProcessEnv) => Promise<OmegaAgentRunner>;
}

/**
 * The night's planner step: resolves PLANNER_MODE, runs the agent planner or
 * the deterministic one, and logs the planner path to the JSONL log. The
 * checkpointing of the plan step stays with the deterministic buildPlan and
 * the night runner's own plan step.
 */
export async function planJobsWithMode(
  options: import("./planner.js").BuildPlanOptions,
  deps: PlanJobsWithModeDeps = {},
): Promise<Plan> {
  const { mode, reason } = resolvePlannerMode(options.env ?? {});
  const modelConfig = resolveAgentModelConfig(options.env ?? {});
  if (mode === "deterministic") {
    await options.logger?.log({
      agent: PLANNER_JOB,
      event: "planner.path",
      detail: { mode, path: "fallback", reason, model: modelConfig?.model, traceId: null },
    });
    return buildPlan(options);
  }

  const runnerFor = deps.runnerFor ?? omegaRunner;
  let result: PlannerAgentResult;
  try {
    const runner = options.plannerRunner ?? (await runnerFor(options.env ?? {}));
    result = await planJobsWithAgent(
      { vitals: options.vitals, openIssues: options.openIssues },
      { runAgent: runner, env: options.env, logger: options.logger },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    result = {
      plan: planJobs(options.vitals, options.openIssues ?? []),
      path: "fallback",
      reason: `omega runner unavailable: ${message}`,
      droppedJobs: [],
      traceId: null,
      filledFromPosition: 0,
    };
  }

  const fallbackModel = (options.env?.LAZARUS_AGENT_FALLBACK_MODEL ?? "").trim();
  const firstModel = modelConfig?.model;
  const runnerFailed =
    result.path === "fallback" &&
    (result.reason.startsWith("model runner failed") || result.reason.startsWith("omega runner unavailable"));
  // A reply the model gave but that carries no usable plan: not valid JSON, not
  // a JSON array, or no job survived validation.
  const unusableReply =
    result.path === "fallback" &&
    (result.reason.startsWith("model output was not valid JSON") ||
      result.reason === "model output was not a JSON array" ||
      result.reason.startsWith("no job survived validation"));
  const hasFallbackModel = fallbackModel !== "" && fallbackModel !== firstModel;
  // A failed runner retries only with a different fallback model; an unusable
  // reply retries even without one, asking the first model once more. Never
  // more than one extra call.
  const shouldRetry = runnerFailed ? hasFallbackModel : unusableReply;
  const retryModel = hasFallbackModel ? fallbackModel : firstModel;

  if (shouldRetry) {
    await options.logger?.log({
      agent: PLANNER_JOB,
      event: "planner.retry",
      detail: { from: firstModel, to: retryModel, reason: result.reason },
    });
    try {
      const retryEnv = { ...(options.env ?? {}), LAZARUS_AGENT_MODEL: retryModel };
      const retryRunner =
        !hasFallbackModel && options.plannerRunner !== undefined
          ? options.plannerRunner
          : await runnerFor(retryEnv);
      const retryResult = await planJobsWithAgent(
        { vitals: options.vitals, openIssues: options.openIssues },
        { runAgent: retryRunner, env: retryEnv, logger: options.logger },
      );
      if (retryResult.path !== "fallback") {
        result = retryResult;
      }
    } catch {
      // keep the first result
    }
  }

  const modelToLog = shouldRetry && result.path === "agent" ? retryModel : modelConfig?.model;
  await options.logger?.log({
    agent: PLANNER_JOB,
    event: "planner.path",
    detail: {
      mode,
      path: result.path,
      reason: result.reason,
      model: modelToLog,
      droppedJobs: result.droppedJobs,
      traceId: result.traceId,
      filledFromPosition: result.filledFromPosition,
    },
  });
  return result.plan;
}

/** The JSON value type re-exported for the tool payload's typing. */
export type { JsonValue };
