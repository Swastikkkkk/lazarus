import { agent, tool } from "@future-agi/omega-sdk";
import type { JsonObject, JsonValue } from "@future-agi/omega-core";
import type { OmegaAgent } from "@future-agi/omega-sdk";
import type { PatientVitals, InstallResult, VitalsBuildResult, VitalsTestResult, AuditResult, OutdatedResult, SonarResult, SonarMetrics } from "./triage.js";
import { tracedCall } from "../tracing.js";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import {
  omegaRunner,
  resolveAgentModelConfig,
  DEFAULT_AGENT_BASE_URL,
  DEFAULT_AGENT_MODEL,
  PLANNER_PROVIDER_ID,
  type OmegaAgentRunner,
  type OmegaRunnerOptions,
  type AgentModelConfig,
} from "./planner-agent.js";

/** The Triage agent's stable id. */
export const TRIAGE_AGENT_ID = "triage";

/** The read-only tool's name. */
export const READ_VITALS_TOOL_NAME = "read_vitals";

/** The concerns the Triage diagnosis may focus on. */
export type Concern =
  | "build"
  | "tests"
  | "security"
  | "deps"
  | "smells"
  | "bugs";

/** The Triage agent's output. */
export interface TriageDiagnosis {
  /** A one-sentence summary, at most 400 characters. */
  summary: string;
  /** At most 5 risks, each at most 160 characters. */
  risks: string[];
  /** Subset of known concerns. */
  focus: Concern[];
}

/** What the read_vitals tool returns: only data the caller passed in. */
export interface ReadVitalsPayload {
  /** The Triage vitals. */
  vitals: PatientVitals;
}

/** The system prompt the Triage agent runs under. */
export const TRIAGE_SYSTEM_PROMPT = [
  "You are a triage agent for a deprecated npm library.",
  "Return only a JSON object with fields summary, risks, and focus.",
  "summary: one sentence, at most 400 characters.",
  "risks: array of at most 5 strings, each at most 160 characters.",
  "focus: array of concerns from this set only: build, tests, security, deps, smells, bugs.",
  "Example: {\"summary\":\"Build fails and tests are flaky.\",\"risks\":[\"npm ci exits 1\",\"3 tests fail intermittently\"],\"focus\":[\"build\",\"tests\"]}",
].join("\n");

/** Builds the Triage agent's one tool, `read_vitals`. It takes no arguments and closes over the vitals the caller passed in; its execute only serializes that data, so it never runs a command or touches the network. */
export function createReadVitalsTool(input: { vitals: PatientVitals }) {
  const payload: ReadVitalsPayload = { vitals: input.vitals };
  return tool({
    name: READ_VITALS_TOOL_NAME,
    description: "Read the Triage vitals (install, build, tests, audit, outdated, sonar). Takes no arguments.",
    execute: () => JSON.parse(JSON.stringify(payload)) as JsonObject,
  });
}

/** Builds the Triage agent: the ordering system prompt plus the read_vitals tool. Nothing is registered or run; pass the result to the injected runner. */
export function createTriageAgent(input: { vitals: PatientVitals }) {
  return agent({
    id: TRIAGE_AGENT_ID,
    name: "Triage",
    instructions: TRIAGE_SYSTEM_PROMPT,
    tools: [createReadVitalsTool(input)],
  });
}

/** The user turn: ask the agent to diagnose the vitals. */
function triageUserPrompt(): string {
  return "Call read_vitals for the patient's vitals, then diagnose. Return only the JSON object.";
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

/** The JSON object the reply carries when the model wrapped it in a code fence or added prose around it: the fence's contents when the reply has a fence, otherwise the text from the first `{` to the last `}`. Undefined when the reply carries neither. */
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

/** The fallback reason when the reply does not parse: its first 200 characters, when any. */
function invalidJsonReason(reply: string): string {
  const snippet = reply.trim().slice(0, 200);
  return snippet === "" ? "model output was not valid JSON" : `model output was not valid JSON: ${snippet}`;
}

/** Validates the parsed diagnosis; returns undefined when valid, otherwise a reason string. */
function validateDiagnosis(parsed: unknown): string | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return "diagnosis is not an object";
  }
  const obj = parsed as Record<string, unknown>;
  const validConcerns: Concern[] = ["build", "tests", "security", "deps", "smells", "bugs"];

  const summary = obj.summary;
  if (typeof summary !== "string" || summary.trim() === "") {
    return "summary is missing or not a string";
  }
  if (summary.length > 400) {
    return `summary exceeds 400 characters (${summary.length})`;
  }

  const risks = obj.risks;
  if (!Array.isArray(risks)) {
    return "risks is not an array";
  }
  if (risks.length > 5) {
    return `risks has ${risks.length} items, maximum is 5`;
  }
  for (let i = 0; i < risks.length; i++) {
    const risk = risks[i];
    if (typeof risk !== "string") {
      return `risks[${i}] is not a string`;
    }
    if (risk.length > 160) {
      return `risks[${i}] exceeds 160 characters (${risk.length})`;
    }
  }

  const focus = obj.focus;
  if (!Array.isArray(focus)) {
    return "focus is not an array";
  }
  for (let i = 0; i < focus.length; i++) {
    const f = focus[i];
    if (typeof f !== "string") {
      return `focus[${i}] is not a string`;
    }
    if (!validConcerns.includes(f as Concern)) {
      return `focus[${i}] is not a known concern: ${f}`;
    }
  }

  return undefined;
}

/** Helper to get audit counts from AuditResult. */
function getAuditCounts(audit: AuditResult): { critical: number; high: number } {
  return { critical: audit.counts.critical, high: audit.counts.high };
}

/** Helper to get outdated packages from OutdatedResult. */
function getOutdatedPackages(outdated: OutdatedResult): string[] {
  return outdated.names;
}

/** Helper to get sonar bugs and code smells from SonarResult. */
function getSonarMetrics(sonar: SonarResult): { bugs: number; codeSmells: number } {
  if (sonar.status === "ok") {
    return { bugs: sonar.metrics.bugs ?? 0, codeSmells: sonar.metrics.codeSmells ?? 0 };
  }
  return { bugs: 0, codeSmells: 0 };
}

/** Builds a deterministic diagnosis from the vitals when the agent fails. */
export function deterministicDiagnosis(vitals: PatientVitals): TriageDiagnosis {
  const risks: string[] = [];
  const focus: Concern[] = [];

  if (vitals.install.exitCode !== 0) {
    const install = vitals.install as InstallResult;
    risks.push(`install failed: ${install.ok === false ? `exit ${install.exitCode}` : "unknown"}`);
    focus.push("build");
  }
  if (vitals.build.exitCode !== 0) {
    const build = vitals.build as VitalsBuildResult;
    risks.push(`build failed: ${build.ok === false ? `exit ${build.exitCode}` : "unknown"}`);
    focus.push("build");
  }
  if ((vitals.tests.failed ?? 0) > 0) {
    risks.push(`${vitals.tests.failed} test(s) failed`);
    focus.push("tests");
  }
  const { critical, high } = getAuditCounts(vitals.audit);
  if (critical > 0 || high > 0) {
    risks.push(`${critical} critical, ${high} high audit advisories`);
    focus.push("security");
  }
  if (vitals.outdated.count > 0) {
    const names = getOutdatedPackages(vitals.outdated).slice(0, 5).join(", ");
    risks.push(`${vitals.outdated.count} outdated packages: ${names}`);
    focus.push("deps");
  }
  const { bugs, codeSmells } = getSonarMetrics(vitals.sonar);
  if (bugs > 0) {
    risks.push(`${bugs} SonarQube bugs`);
    focus.push("bugs");
  }
  if (codeSmells > 0) {
    risks.push(`${codeSmells} SonarQube code smells`);
    focus.push("smells");
  }

  // Deduplicate focus
  const uniqueFocus = Array.from(new Set(focus));

  const parts: string[] = [];
  if (vitals.install.exitCode !== 0) parts.push("install failed");
  if (vitals.build.exitCode !== 0) parts.push("build failed");
  if ((vitals.tests.failed ?? 0) > 0) parts.push(`${vitals.tests.failed} tests failed`);
  if (critical > 0 || high > 0) parts.push("audit advisories");
  if (vitals.outdated.count > 0) parts.push(`${vitals.outdated.count} outdated`);
  if (bugs > 0) parts.push(`${bugs} bugs`);
  if (codeSmells > 0) parts.push(`${codeSmells} smells`);

  const summary = parts.length > 0 ? `${parts.join(", ")}.` : "All vitals are healthy.";

  return { summary, risks, focus: uniqueFocus };
}

/** Input for the Triage agent runner. */
export interface TriageAgentInput {
  vitals: PatientVitals;
}

/** Options for the Triage agent runner. */
export interface TriageAgentOptions {
  /** The Omega agent runner; defaults to omegaRunner(env). */
  runAgent?: OmegaAgentRunner;
  /** Environment for LAZARUS_AGENT_BASE_URL, LAZARUS_AGENT_MODEL, NVIDIA_API_KEY. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Logs the triage.diagnosis event when given. */
  logger?: JsonlLogger;
}

/** Runs the Triage Omega agent, falling back to deterministic diagnosis on any failure. Returns the diagnosis and records which path ran and why; logs the triage.diagnosis event when a logger is given. */
export async function diagnoseWithAgent(
  input: TriageAgentInput,
  options: TriageAgentOptions = {},
): Promise<{ diagnosis: TriageDiagnosis; path: "agent" | "fallback"; reason: string; traceId: string | null }> {
  const result = await runTriageDiagnosis(input, options);
  await options.logger?.log({
    agent: TRIAGE_AGENT_ID,
    event: "triage.diagnosis",
    detail: {
      path: result.path,
      reason: result.reason,
      summary: result.diagnosis.summary,
      risks: result.diagnosis.risks,
      focus: result.diagnosis.focus,
      traceId: result.traceId,
    },
  });
  return result;
}

/** The diagnosis itself: the deterministic guards first, then the model with a fallback on any failure. */
async function runTriageDiagnosis(
  input: TriageAgentInput,
  options: TriageAgentOptions = {},
): Promise<{ diagnosis: TriageDiagnosis; path: "agent" | "fallback"; reason: string; traceId: string | null }> {
  const env = options.env ?? {};
  const fallback = (reason: string, traceId: string | null = null) => ({
    diagnosis: deterministicDiagnosis(input.vitals),
    path: "fallback" as const,
    reason,
    traceId,
  });

  // PLANNER_MODE=deterministic disables every agent: the diagnosis skips the model entirely.
  if ((env.PLANNER_MODE ?? "").trim().toLowerCase() === "deterministic") {
    return fallback("agents disabled by PLANNER_MODE=deterministic");
  }
  // Without NVIDIA_API_KEY there is no model provider: fall back before building a runner.
  if ((env.NVIDIA_API_KEY ?? "").trim() === "") {
    return fallback("no NVIDIA_API_KEY; using deterministic diagnosis");
  }

  let runner: OmegaAgentRunner;
  try {
    runner = options.runAgent ?? (await omegaRunner(env));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (message.includes("NVIDIA_API_KEY is not set")) {
      return fallback("no NVIDIA_API_KEY; using deterministic diagnosis");
    }
    return fallback(`omega runner failed: ${message}`);
  }
  let output: Awaited<ReturnType<OmegaAgentRunner>> | undefined;
  let traceId: string | null = null;

  try {
    const call = await tracedCall("triage.agent", () =>
      runner(createTriageAgent(input), triageUserPrompt()),
    );
    output = call.value;
    traceId = output?.traceId ?? call.traceId;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fallback(`omega runner failed: ${message}`);
  }

  const reply = contentText(output?.content);
  const text = stripFences(reply.trim());
  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    const extracted = extractJsonObject(reply.trim());
    if (extracted === undefined || extracted === text) {
      return fallback(invalidJsonReason(reply));
    }
    try {
      parsed = JSON.parse(extracted);
    } catch {
      return fallback(invalidJsonReason(reply));
    }
  }

  const validationError = validateDiagnosis(parsed);
  if (validationError !== undefined) {
    return fallback(`validation failed: ${validationError}`, traceId);
  }

  return {
    diagnosis: parsed as TriageDiagnosis,
    path: "agent",
    reason: "model diagnosis accepted",
    traceId,
  };
}

/** Re-export types and helpers from planner-agent for consumers that need them. */
export type { OmegaAgentRunner, OmegaRunnerOptions, AgentModelConfig };
export { omegaRunner, resolveAgentModelConfig, DEFAULT_AGENT_BASE_URL, DEFAULT_AGENT_MODEL, PLANNER_PROVIDER_ID };