import { agent, tool } from "@future-agi/omega-sdk";
import type { JsonObject, JsonValue, ModelProvider } from "@future-agi/omega-core";
import type { OmegaAgentRunner } from "../agents/planner.js";
import { tracedCall } from "../tracing.js";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import {
  resolveAgentModelConfig,
  omegaRunner,
  type OmegaRunnerOptions,
  DEFAULT_AGENT_BASE_URL,
  DEFAULT_AGENT_MODEL,
  PLANNER_PROVIDER_ID,
} from "../agents/planner-agent.js";
import type { MorningModel } from "./chart.js";

/** The path the nurse took: the Omega agent, or the deterministic fallback. */
export type NursePath = "agent" | "fallback";

/** What the nurse agent produced, and which path ran. */
export interface NurseAgentResult {
  /** The nurse's note: headline, notes, next-night suggestions. */
  note: NurseNote;
  /** Which path ran. */
  path: NursePath;
  /** Why this path ran. */
  reason: string;
  /** The trace id of the nurse's traced agent run; null when no traced run produced one. */
  traceId: string | null;
}

/** The nurse's note content. */
export interface NurseNote {
  /** One headline, at most 140 characters. */
  headline: string;
  /** Up to 5 notes, each at most 200 characters. */
  notes: string[];
  /** Up to 3 suggestions for the next night, each at most 160 characters. */
  nextNight: string[];
}

/** The data the read_night tool returns: only facts from the morning model, no file contents, diffs or secrets. */
export interface ReadNightPayload {
  /** Jobs with their status, stage, and short reasons. */
  jobs: NightJobFact[];
  /** Totals across the night. */
  totals: NightTotals;
  /** The triage diagnosis event if the log has one. */
  triageDiagnosis?: TriageDiagnosisFact;
}

/** One job's facts from the night. */
export interface NightJobFact {
  /** The job id (e.g., "J01"). */
  id: string;
  /** The job's title when known. */
  title?: string;
  /** The job's final status. */
  status: "merged" | "rejected" | "needs_human";
  /** The stage where it ended. */
  stage: string;
  /** Short reasons from the last event for this job. */
  reasons: string[];
  /** Gate condition values when present. */
  gateConditions?: GateConditionFact[];
}

/** A gate condition fact. */
export interface GateConditionFact {
  metricName: string;
  status: string;
  actualValue: string;
  errorThreshold: string;
}

/** Totals for the night. */
export interface NightTotals {
  merged: number;
  rejected: number;
  needsHuman: number;
  hoursOnShift: number | null;
  restarts: number;
}

/** The triage diagnosis fact, if present. */
export interface TriageDiagnosisFact {
  summary: string;
  concerns: string[];
}

/** The system prompt the Nurse agent runs under. */
const NURSE_SYSTEM_PROMPT = [
  "You are the Night Nurse. Read the night's facts and write a concise note for the morning report.",
  "Return only JSON with fields: headline (≤140 chars), notes (≤5 items, each ≤200 chars), nextNight (≤3 items, each ≤160 chars).",
  "Every job id you mention must exist in the night's jobs; otherwise the note is rejected.",
  "No prose outside the JSON. Wrap the JSON in a markdown code fence if you like.",
].join("\n");

/** The read-only tool's name. */
export const READ_NIGHT_TOOL_NAME = "read_night";

/** The Nurse agent's stable id. */
export const NURSE_AGENT_ID = "nurse";

/**
 * Builds the Nurse's one tool, `read_night`. It takes no arguments and
 * closes over the model the caller passed in; its execute only serializes
 * that data, so it never runs a command or touches the network.
 */
export function createReadNightTool(model: MorningModel) {
  const jobs: NightJobFact[] = model.treatments.map((t) => ({
    id: t.jobId,
    title: t.title || undefined,
    status: "merged" as const,
    stage: "merge",
    reasons: t.gateConditions.length > 0 ? t.gateConditions.map((c) => `${c.metricName ?? c.metricKey}: ${c.status}`) : ["gate passed"],
    gateConditions: t.gateConditions.map((c) => ({
      metricName: c.metricName ?? c.metricKey ?? "unknown",
      status: c.status ?? "",
      actualValue: c.actualValue ?? "",
      errorThreshold: c.errorThreshold ?? "",
    })),
  }));

  // Add rejected and needs_human jobs from complications
  for (const complication of model.complications) {
    if (complication.job && !jobs.some((j) => j.id === complication.job)) {
      const isRejected = complication.kind === "rejected fix";
      const isNeedsHuman = complication.kind === "needs a human";
      if (isRejected || isNeedsHuman) {
        jobs.push({
          id: complication.job,
          status: isRejected ? "rejected" : "needs_human",
          stage: complication.kind === "rejected fix" ? "verification" : "surgeon",
          reasons: [complication.text.slice(0, 200)],
        });
      }
    }
  }

  // Also check failures for any additional jobs
  for (const failure of model.failures) {
    // Extract job id from failure text like "J02 (Update form-data...) failed: ..."
    const match = failure.match(/^(\S+)/);
    if (match && !jobs.some((j) => j.id === match[1])) {
      const jobId = match[1];
      // Check if it's in doctor (needs_human)
      const inDoctor = model.doctor.some((d) => d.startsWith(jobId + " "));
      jobs.push({
        id: jobId,
        status: inDoctor ? "needs_human" : "rejected",
        stage: "unknown",
        reasons: [failure.slice(0, 200)],
      });
    }
  }

  const totals: NightTotals = {
    merged: model.treatments.length,
    rejected: model.complications.filter((c) => c.kind === "rejected fix").length,
    needsHuman: model.complications.filter((c) => c.kind === "needs a human").length,
    hoursOnShift: model.hoursOnShift,
    restarts: model.restarts,
  };

  // Build triage diagnosis from the first triage.vitals event's detail
  let triageDiagnosis: TriageDiagnosisFact | undefined;
  // The model doesn't have direct access to triage diagnosis, but we can infer from vitals
  // For now, leave undefined - could be enhanced later

  const payload: ReadNightPayload = { jobs, totals, triageDiagnosis };

  return tool({
    name: READ_NIGHT_TOOL_NAME,
    description: "Read the night's facts: jobs with status, stage, reasons, gate conditions, totals, and triage diagnosis. Takes no arguments.",
    execute: () => JSON.parse(JSON.stringify(payload)) as JsonObject,
  });
}

/**
 * Builds the Nurse agent: the ordering system prompt plus the read_night
 * tool. Nothing is registered or run; pass the result to the injected runner.
 */
export function createNurseAgent(model: MorningModel) {
  return agent({
    id: NURSE_AGENT_ID,
    name: "Nurse",
    instructions: NURSE_SYSTEM_PROMPT,
    tools: [createReadNightTool(model)],
  });
}

/** The user turn: ask the nurse to write the note. */
function nurseUserPrompt(): string {
  return "Call read_night for the night's facts, then write the nurse's note. Return only the JSON.";
}

/** The run output's content as plain text. */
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

/** Strips markdown code fences the model may have wrapped its JSON in. */
function stripFences(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("```")) {
    return trimmed;
  }
  const lines = trimmed.split("\n");
  if (lines.length >= 2 && lines[lines.length - 1]?.trim() === "```") {
    lines.pop();
  }
  return lines.slice(1).join("\n").trim();
}

/** Extracts JSON object from text that may have fences or surrounding prose. */
function extractJsonObject(text: string): string | undefined {
  const open = text.indexOf("```");
  if (open !== -1) {
    const lineEnd = text.indexOf("\n", open);
    if (lineEnd === -1) {
      return undefined;
    }
    const close = text.indexOf("```", lineEnd + 1);
    return (close === -1 ? text.slice(lineEnd + 1) : text.slice(lineEnd + 1, close)).trim();
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start !== -1 && end > start ? text.slice(start, end + 1) : undefined;
}

/** Validates the nurse's note against the night's jobs. */
function validateNurseNote(note: unknown, validJobIds: ReadonlySet<string>): { valid: boolean; reason?: string } {
  if (typeof note !== "object" || note === null || Array.isArray(note)) {
    return { valid: false, reason: "note is not an object" };
  }
  const obj = note as Record<string, unknown>;

  const headline = obj.headline;
  if (typeof headline !== "string" || headline.length > 140) {
    return { valid: false, reason: "headline missing or exceeds 140 characters" };
  }

  const notes = obj.notes;
  if (!Array.isArray(notes) || notes.length > 5) {
    return { valid: false, reason: "notes must be an array of at most 5 items" };
  }
  for (const n of notes) {
    if (typeof n !== "string" || n.length > 200) {
      return { valid: false, reason: "each note must be a string of at most 200 characters" };
    }
  }

  const nextNight = obj.nextNight;
  if (!Array.isArray(nextNight) || nextNight.length > 3) {
    return { valid: false, reason: "nextNight must be an array of at most 3 items" };
  }
  for (const n of nextNight) {
    if (typeof n !== "string" || n.length > 160) {
      return { valid: false, reason: "each nextNight item must be a string of at most 160 characters" };
    }
  }

  // Check that every mentioned job id exists in the night
  const allText = [headline, ...notes, ...nextNight].join(" ");
  const jobIdPattern = /\bJ\d+\b/g;
  let match: RegExpExecArray | null;
  while ((match = jobIdPattern.exec(allText)) !== null) {
    if (!validJobIds.has(match[0])) {
      return { valid: false, reason: `unknown job id "${match[0]}" mentioned in note` };
    }
  }

  return { valid: true };
}

/** Options for runNurseAgent; the Omega runner is injected for tests. */
export interface NurseAgentOptions {
  /** The Omega runner; when omitted, the real runner is built from the environment. */
  runAgent?: OmegaAgentRunner;
  /** Environment for model config (NVIDIA_API_KEY, LAZARUS_AGENT_BASE_URL, LAZARUS_AGENT_MODEL). */
  env?: NodeJS.ProcessEnv;
  /** Overrides the fetch function; tests use this to avoid the network. */
  fetch?: typeof fetch;
  /** Logs the nurse.path event when given. */
  logger?: JsonlLogger;
}

/** Runs the Nurse agent over the morning model, falling back deterministically when needed. */
export async function runNurseAgent(
  model: MorningModel,
  options: NurseAgentOptions = {},
): Promise<NurseAgentResult> {
  const env = options.env ?? process.env;
  const validJobIds = new Set([
    ...model.treatments.map((t) => t.jobId),
    ...model.complications.filter((c) => c.job).map((c) => c.job!),
    ...model.failures.map((f) => f.match(/^(\S+)/)?.[1]).filter((id): id is string => id !== undefined),
    ...model.doctor.map((d) => d.match(/^(\S+)/)?.[1]).filter((id): id is string => id !== undefined),
  ]);

  const fallback = (reason: string, traceId: string | null = null): NurseAgentResult => ({
    note: buildFallbackNote(model),
    path: "fallback",
    reason,
    traceId,
  });

  const runner = options.runAgent;
  if (runner === undefined) {
    const config = resolveAgentModelConfig(env);
    if (config === undefined) {
      return fallback("NVIDIA_API_KEY is not set");
    }
    try {
      const builtRunner = await omegaRunner(env, { fetch: options.fetch });
      return runWithRunner(builtRunner, model, validJobIds, options.logger);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return fallback(`omega runner unavailable: ${message}`);
    }
  }

  return runWithRunner(runner, model, validJobIds, options.logger);
}

async function runWithRunner(
  runner: OmegaAgentRunner,
  model: MorningModel,
  validJobIds: ReadonlySet<string>,
  logger?: JsonlLogger,
): Promise<NurseAgentResult> {
  let output: Awaited<ReturnType<OmegaAgentRunner>> | undefined;
  let traceId: string | null = null;
  try {
    const call = await tracedCall("nurse.agent", () =>
      runner(createNurseAgent(model), nurseUserPrompt()),
    );
    output = call.value;
    traceId = output?.traceId ?? call.traceId;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fallback(model, `model runner failed: ${message}`);
  }

  const reply = contentText(output?.content);
  const text = stripFences(reply.trim());
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const extracted = extractJsonObject(reply.trim());
    if (extracted === undefined || extracted === text) {
      return fallback(model, "model output was not valid JSON");
    }
    try {
      parsed = JSON.parse(extracted);
    } catch {
      return fallback(model, "model output was not valid JSON");
    }
  }

  const validation = validateNurseNote(parsed, validJobIds);
  if (!validation.valid) {
    return fallback(model, validation.reason ?? "note validation failed");
  }

  const note = parsed as NurseNote;
  await logger?.log({
    agent: NURSE_AGENT_ID,
    event: "nurse.path",
    detail: { path: "agent", reason: "model note accepted", traceId },
  });

  return { note, path: "agent", reason: "model note accepted", traceId };
}

export function buildFallbackNote(model: MorningModel): NurseNote {
  const { merged, rejected, needsHuman } = {
    merged: model.treatments.length,
    rejected: model.complications.filter((c) => c.kind === "rejected fix").length,
    needsHuman: model.complications.filter((c) => c.kind === "needs a human").length,
  };

  const headline = `Night closed: ${merged} merged, ${rejected} rejected, ${needsHuman} need a human`;

  const rejectionReasons = model.complications
    .filter((c) => c.kind === "rejected fix")
    .flatMap((c) => c.text.split(": ").slice(1).join(": ").split("; "))
    .slice(0, 5);

  const notes = rejectionReasons.length > 0
    ? rejectionReasons.map((r) => r.slice(0, 200))
    : ["No rejections recorded."];

  // Stages that failed most
  const stageCounts = new Map<string, number>();
  for (const c of model.complications) {
    if (c.kind === "rejected fix" || c.kind === "needs a human") {
      const stage = c.text.match(/at (\w+)/)?.[1] ?? "unknown";
      stageCounts.set(stage, (stageCounts.get(stage) ?? 0) + 1);
    }
  }
  const topStages = [...stageCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([stage]) => `Investigate ${stage} failures`);

  const nextNight = topStages.length > 0 ? topStages : ["Review rejected jobs", "Check triage vitals"];

  return { headline, notes, nextNight };
}

function fallback(model: MorningModel, reason: string, traceId: string | null = null): NurseAgentResult {
  return {
    note: buildFallbackNote(model),
    path: "fallback",
    reason,
    traceId,
  };
}