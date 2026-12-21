/**
 * Future AGI scoring of the night's own words.
 *
 * The morning report claims how the night went; this module scores those
 * claims against the facts the night recorded. Two layers:
 *
 * - Local checks (no API calls): every ticket title must be one line and
 *   shorter than 60 characters, and the handover card shorter than 900.
 * - Cloud checks (Groundedness and Factual Accuracy) on the handover card
 *   against the plain facts of the night, but only when FI_API_KEY and
 *   FI_SECRET_KEY are both set. Any cloud failure becomes "not scored",
 *   never a crash, and keys never appear in any result, error or log text.
 */

import { Evaluator } from "@future-agi/ai-evaluation";
import { LocalEvaluator } from "@future-agi/ai-evaluation/local";
import type { MorningModel, TreatmentEntry } from "../nurse/chart.js";

/** One scored claim: a case name, the night's words, and the plain facts behind them. */
export interface EvalCase {
  /** Case name: "handover" or "ticket:<job id>". */
  name: string;
  /** The night's own words for this case. */
  response: string;
  /** Plain fact lines, one fact per line, built only from the MorningModel. */
  context: string[];
}

/** One local metric check's outcome. */
export interface LocalCheckResult {
  name: string;
  metric: string;
  score: number | null;
  passed: boolean;
}

/** One cloud metric's outcome; score is null when the metric could not run. */
export interface CloudCheckResult {
  name: string;
  metric: string;
  score: number | null;
  reason: string;
}

/** What summarize reports about a batch of results. */
export interface EvalSummary {
  /** How many results carry a numeric score. */
  scored: number;
  /** How many checks passed. */
  passed: number;
  /** The lowest score seen, null when nothing was scored. */
  lowest: number | null;
  /** The one-line report text. */
  text: string;
}

/** One result of any layer, for summarize. */
export interface ScoredResult {
  name: string;
  metric: string;
  score: number | null;
  passed?: boolean;
  reason?: string;
}

/** The subset of the SDK's Evaluator this module uses; tests inject a fake. */
export interface CloudEvaluator {
  evaluate(
    evalTemplate: string,
    inputs: Record<string, string | string[]>,
    options?: { timeout?: number },
  ): Promise<{ eval_results: Array<{ output?: unknown; reason?: unknown } | null> }>;
}

/** The cloud evaluator: scores the handover case against Future AGI. */
export interface FutureAgiEvaluator {
  runCloud(cases: EvalCase[]): Promise<CloudCheckResult[]>;
}

/** The cloud timeout per metric call, in seconds. */
const CLOUD_TIMEOUT_SECONDS = 60;

/** The longest reason text a cloud result keeps. */
const MAX_REASON_CHARS = 160;

/** The longest a ticket title may be for the local length check. */
const MAX_TICKET_TITLE_CHARS = 60;

/** The longest the handover card may be for the local length check. */
const MAX_HANDOVER_CHARS = 900;

/**
 * The ticket title for one treatment. src/jira/titles.ts has no ticketTitle
 * yet, so the treatment's own label is its title; when that module lands, its
 * ticketTitle takes over here.
 */
function ticketTitle(treatment: TreatmentEntry): string {
  return treatment.title;
}

/** The plain facts of one treatment, one fact per line. */
export function treatmentFacts(treatment: TreatmentEntry): string[] {
  return [
    `merged job ${treatment.jobId}: ${treatment.title}`,
    `quality gate: ${treatment.gateStatus ?? "unknown"}`,
    `commit: ${treatment.commitSha ?? "unknown"}`,
  ];
}

/** The plain facts of the whole night, one fact per line, from the model only. */
function modelFacts(model: MorningModel): string[] {
  const facts: string[] = [];
  for (const treatment of model.treatments) {
    facts.push(...treatmentFacts(treatment));
  }
  for (const failure of model.failures) {
    facts.push(failure);
  }
  for (const item of model.doctor) {
    facts.push(item);
  }
  for (const entry of model.noSafeFix) {
    facts.push(`no safe fix for ${entry.name} (${entry.severity}): ${entry.reason}`);
  }
  for (const row of model.vitalsRows) {
    facts.push(`vital ${row.label}: ${row.before ?? "unknown"} -> ${row.after ?? "unknown"}`);
  }
  return facts;
}

/**
 * Builds the eval cases from the morning model and the chat card: the
 * handover case carries the card text, and every treatment adds a ticket case
 * whose response is the ticket title and whose context is that treatment's
 * facts.
 */
export function buildEvalCases(model: MorningModel, cardText: string): EvalCase[] {
  const cases: EvalCase[] = [{ name: "handover", response: cardText, context: modelFacts(model) }];
  for (const treatment of model.treatments) {
    cases.push({
      name: `ticket:${treatment.jobId}`,
      response: ticketTitle(treatment),
      context: treatmentFacts(treatment),
    });
  }
  return cases;
}

/** Reads one local metric run into a check result. */
function localResult(testCase: EvalCase, metric: string, outcome: { results: { eval_results: Array<{ output?: unknown } | null> } }): LocalCheckResult {
  const output = outcome.results.eval_results[0]?.output;
  const score = typeof output === "number" ? output : output === true ? 1 : output === false ? 0 : null;
  return { name: testCase.name, metric, score, passed: score === 1 };
}

/**
 * Runs the local checks with no API calls: ticket titles must pass one_line
 * and length_less_than 60, the handover must pass length_less_than 900.
 */
export function runLocalChecks(cases: readonly EvalCase[]): LocalCheckResult[] {
  const evaluator = new LocalEvaluator();
  const results: LocalCheckResult[] = [];
  for (const testCase of cases) {
    const inputs = [{ response: testCase.response }];
    if (testCase.name === "handover") {
      results.push(localResult(testCase, "length_less_than", evaluator.evaluate("length_less_than", inputs, { maxLength: MAX_HANDOVER_CHARS })));
      continue;
    }
    results.push(localResult(testCase, "one_line", evaluator.evaluate("one_line", inputs)));
    results.push(localResult(testCase, "length_less_than", evaluator.evaluate("length_less_than", inputs, { maxLength: MAX_TICKET_TITLE_CHARS })));
  }
  return results;
}

/** Runs one cloud metric; every failure becomes "not scored", never a throw. */
async function runCloudMetric(evaluator: CloudEvaluator, testCase: EvalCase, metric: string): Promise<CloudCheckResult> {
  try {
    const outcome = await evaluator.evaluate(
      metric,
      { response: [testCase.response], context: [testCase.context.join("\n")] },
      { timeout: CLOUD_TIMEOUT_SECONDS },
    );
    const entry = outcome.eval_results[0];
    const score = typeof entry?.output === "number" ? entry.output : null;
    const reason = typeof entry?.reason === "string" ? entry.reason.slice(0, MAX_REASON_CHARS) : "";
    return { name: testCase.name, metric, score, reason };
  } catch {
    // The error text may contain keys or SDK internals: none of it is kept.
    return { name: testCase.name, metric, score: null, reason: "not scored" };
  }
}

/**
 * Builds the cloud evaluator, or null unless FI_API_KEY and FI_SECRET_KEY are
 * both set. The keys go straight into the SDK client and never into any
 * result, error or log text.
 */
export function createFutureAgiEvaluator(options: {
  env: NodeJS.ProcessEnv;
  evaluatorFactory?: () => CloudEvaluator;
}): FutureAgiEvaluator | null {
  const apiKey = options.env.FI_API_KEY?.trim() ?? "";
  const secretKey = options.env.FI_SECRET_KEY?.trim() ?? "";
  if (apiKey === "" || secretKey === "") {
    return null;
  }
  const evaluator: CloudEvaluator =
    options.evaluatorFactory !== undefined ? options.evaluatorFactory() : new Evaluator({ fiApiKey: apiKey, fiSecretKey: secretKey });
  return {
    async runCloud(cases: readonly EvalCase[]): Promise<CloudCheckResult[]> {
      const results: CloudCheckResult[] = [];
      for (const testCase of cases) {
        if (testCase.name !== "handover") {
          continue;
        }
        results.push(await runCloudMetric(evaluator, testCase, "Groundedness"));
        results.push(await runCloudMetric(evaluator, testCase, "Factual Accuracy"));
      }
      return results;
    },
  };
}

/** Formats one score for the one-line text: two decimals, or "not scored". */
function formatScore(score: number | null): string {
  return score === null ? "not scored" : score.toFixed(2);
}

/** The two cloud metrics; every other result is a local (offline) check. */
const CLOUD_METRICS: readonly string[] = ["Groundedness", "Factual Accuracy"];

function isCloudResult(result: ScoredResult): boolean {
  return CLOUD_METRICS.includes(result.metric);
}

/**
 * Summarizes a batch of results: how many scored, how many passed, the lowest
 * score, and the one-line text, which always says something. The segments,
 * in order: "handover grounded <score>" and "facts <score>" when cloud
 * results exist, "<passed> of <total> offline checks passed" for every local
 * check (handover and tickets together), then "cloud scores off (no Future
 * AGI keys)" when no cloud results were given at all, or "cloud not scored"
 * when cloud results exist but none scored, e.g.
 * "Future AGI: handover grounded 0.92, facts 0.88, 5 of 5 offline checks passed".
 */
export function summarize(results: readonly ScoredResult[]): EvalSummary {
  // "Scored" counts cloud metrics that produced a score; local pass/fail
  // checks carry no score of their own and are reported in the offline count.
  const scored = results.filter((result) => result.score !== null && result.reason !== undefined).length;
  const passed = results.filter((result) => result.passed === true).length;
  const scores = results
    .filter((result) => result.score !== null && result.reason !== undefined)
    .map((result) => result.score as number);
  const lowest = scores.length === 0 ? null : Math.min(...scores);

  const segments: string[] = [];
  const grounded = results.find((result) => result.name === "handover" && result.metric === "Groundedness");
  const facts = results.find((result) => result.name === "handover" && result.metric === "Factual Accuracy");
  if (grounded !== undefined) {
    segments.push(`handover grounded ${formatScore(grounded.score)}`);
  }
  if (facts !== undefined) {
    segments.push(`facts ${formatScore(facts.score)}`);
  }
  const offlineResults = results.filter((result) => !isCloudResult(result));
  if (offlineResults.length > 0) {
    const passedOffline = offlineResults.filter((result) => result.passed === true).length;
    segments.push(`${passedOffline} of ${offlineResults.length} offline checks passed`);
  }
  const cloudResults = results.filter(isCloudResult);
  if (cloudResults.length === 0) {
    segments.push("cloud scores off (no Future AGI keys)");
  } else if (!cloudResults.some((result) => result.score !== null)) {
    segments.push("cloud not scored");
  }
  return { scored, passed, lowest, text: `Future AGI: ${segments.join(", ")}` };
}
