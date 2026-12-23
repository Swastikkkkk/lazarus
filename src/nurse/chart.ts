/**
 * The morning chart's model.
 *
 * Everything the two report files show is computed here, once, from the
 * night's inputs: the JSONL events, the checkpoint state, the Tirion session
 * store and the environment. The function is pure — files are read before it
 * runs — so the chart can be tested from fixtures without a filesystem.
 */

import { repoNameFromUrl } from "../agents/triage.js";
import type { CheckpointRecord } from "../state/checkpoint-store.js";
import type { GateCondition } from "../agents/gate.js";
import {
  countRestarts,
  detailBoolean,
  detailNumber,
  detailString,
  detailStringArray,
  eventsInOrder,
  hoursBetween,
  jobNoSafeFixEntries,
  nightFinish,
  nightStartedAt,
  restartsDownSeconds,
  type JobNoSafeFixEntry,
  type NightEvent,
} from "./events.js";
import { buildMonitor, type MonitorModel } from "./monitor.js";
import { commitUrl, sonarDashboardUrl, workflowRunUrl } from "./proof.js";
import { renderTimelineText } from "./timeline.js";
import { diffVitals, toVitalsSnapshot, type VitalsRow, type VitalsSnapshot } from "./vitals.js";
import type { NoSafeFixEntry as KnownNoSafeFixEntry } from "../memory/no-safe-fix.js";

export type { JobNoSafeFixEntry } from "./events.js";

/** One merged job in the treatment log, with every number's proof link. */
export interface TreatmentEntry {
  jobId: string;
  title: string;
  /** The partial text of a job only partly fixed: its job.partial note up to the first list of names. Absent when the job was fully fixed. */
  partial?: string;
  /** The message the merge wrote for this commit. */
  commitMessage: string;
  commitSha: string | null;
  commitLink: string | null;
  sessionId: string | null;
  sessionLink: string | null;
  gateStatus: string | null;
  gateLink: string | null;
  /** The quality gate conditions for this job. */
  gateConditions: GateCondition[];
  /** The trace ids of the job's Omega agent calls, in the order the log recorded them. */
  traceIds: string[];
}

/** One thing that went wrong, for the Complications section. */
export interface Complication {
  kind: "rejected fix" | "needs a human" | "crash" | "skipped";
  job?: string;
  /** The job's title when known, so plain reports can show it next to the job id. */
  title?: string;
  text: string;
}

/** The full chart, ready for the Markdown and HTML renderers. */
export interface MorningModel {
  patientName: string;
  admittedAt: string | null;
  dischargedAt: string | null;
  hoursOnShift: number | null;
  restarts: number;
  /**
   * The total seconds of the gaps the restarts stated (the sinceLastEventSeconds
   * of their night.resumed events); null when no restart stated one, so the
   * reports show no time-down line rather than a guess.
   */
  restartsDownSeconds?: number | null;
  /** Local proof path every count taken from the log links to. */
  logProofPath: string | null;
  /** Every log file of the night, in the order the files ran; more than one when the night ran in several legs. */
  logProofPaths?: string[];
  vitalsRows: VitalsRow[];
  timeline: string;
  treatments: TreatmentEntry[];
  complications: Complication[];
  /** "What failed", as plain sentences. */
  failures: string[];
  /** "Needs a doctor": needs-human jobs and anything the gate still reports. */
  doctor: string[];
  /** The Planner's traced run: its trace id and the path it took, from the planner.path event. */
  planner: { traceId: string | null; path: string | null };
  runStamp: string | null;
  /** Security advisories with no safe automated fix (from planner). */
  noSafeFix: NoSafeFixEntry[];
  /** Low or moderate findings that were not planned because no safe fix exists. */
  skippedNoSafeFix: SkippedNoSafeFixEntry[];
  /** Jobs the Surgeon refused as unsafe (job.no_safe_fix events): honest refusals, not failures. */
  jobNoSafeFix?: JobNoSafeFixEntry[];
  /**
   * The test files the night's last triage.vitals measurement still lists as
   * failing, when that measurement came after the night's last job. Absent
   * when the night logged no measurement after its last job, or no job at
   * all: the card then cannot tell which failing-tests jobs another fix
   * already cured. The reports do not read it.
   */
  stillFailingFiles?: string[];
  /** Findings the crew remembers as having no safe fix (from no-safe-fix.json). */
  knownNoSafeFix: KnownNoSafeFixEntry[];
  /** The ICU monitor view's numbers for the night: its beats and its tiles. */
  monitor?: MonitorModel;
}

/** A refused job's label: "J09 (its title)" when the log has a title, else the job id. */
export function noSafeFixJobLabel(entry: Pick<JobNoSafeFixEntry, "jobId" | "title">): string {
  return entry.title === undefined ? entry.jobId : `${entry.jobId} (${entry.title})`;
}

/**
 * A number of seconds as a short readable span: "1h 2m 5s", "45s", "0s". Zero
 * hours and zero minutes drop out; a span under a whole second reads "0s", and
 * an unreadable or non-positive total reads "0s" too, never a crash.
 */
export function formatDurationSeconds(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return "0s";
  }
  const seconds = Math.floor(totalSeconds);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  const parts: string[] = [];
  if (hours > 0) {
    parts.push(`${hours}h`);
  }
  if (minutes > 0) {
    parts.push(`${minutes}m`);
  }
  if (rest > 0 || parts.length === 0) {
    parts.push(`${rest}s`);
  }
  return parts.join(" ");
}

/** A security advisory that the planner could not produce a safe fix job for. */
export interface NoSafeFixEntry {
  /** The vulnerable package name. */
  name: string;
  /** The advisory severity. */
  severity: "critical" | "high";
  /** Plain reason why no safe fix job was planned. */
  reason: string;
}

/** A low or moderate finding that was not planned because no safe fix exists. */
export interface SkippedNoSafeFixEntry {
  /** The vulnerable package name. */
  name: string;
  /** The advisory severity. */
  severity: "low" | "moderate";
  /** Plain reason why no job was planned. */
  reason: string;
}

export interface ChartInput {
  events: readonly NightEvent[];
  checkpointRecords: readonly CheckpointRecord[];
  sessionIds: ReadonlyMap<string, string>;
  env: NodeJS.ProcessEnv;
  /** Path of the JSONL log, for the "local file path" proof links. */
  jsonlPath: string | null;
  /** Every log file of the night, in the order the files ran. Defaults to the one jsonlPath. */
  logProofPaths?: readonly string[];
  runStamp: string | null;
  /** The remembered no-safe-fix findings, when the caller read them. Defaults to none. */
  knownNoSafeFix?: readonly KnownNoSafeFixEntry[];
  /** SonarQube base URL override, for tests only. */
  sonarBaseUrl?: string;
}

/** Builds the whole chart model from the night's inputs. */
export function buildMorningModel(input: ChartInput): MorningModel {
  const ordered = eventsInOrder(input.events);
  const finish = nightFinish(ordered);
  const admittedAt = nightStartedAt(ordered, input.runStamp ?? undefined) ?? null;
  const logProofPaths = resolveLogProofPaths(input);
  // An unclosed log is a crash in itself: no night.finished, no discharge. A
  // night that ran over several log files still ends at its last logged event
  // when no file wrote night.finished, so the hours cover the whole night.
  const lastEvent = ordered[ordered.length - 1];
  const dischargedAt =
    finish !== undefined
      ? finish.ts
      : logProofPaths.length > 1 && lastEvent !== undefined
        ? lastEvent.ts
        : null;

  const projectKey = input.env.SONAR_PROJECT_KEY_PATIENT?.trim() ?? "";
  const projectUrl = sonarDashboardUrl(projectKey, undefined, input.sonarBaseUrl);
  const vitals = vitalsBeforeAndAfter(ordered);
  const vitalsRows = diffVitals(vitals.before, vitals.after, {
    sonarUrl: projectUrl,
    logPath: input.jsonlPath,
  });

  const titles = titlesByJob(ordered);
  const merges = mergedJobs(ordered, input.checkpointRecords);
  const partials = partialTextByJob(ordered);
  const gateUrls = gateLinks(ordered, projectKey, input.sonarBaseUrl);
  const traces = traceIdsByJob(ordered);
  const sessions = input.sessionIds;
  const workflowUrl = workflowRunUrl(input.env);

  const treatments: TreatmentEntry[] = merges.map((merge) => {
    const title = titles.get(merge.jobId) ?? "";
    const gate = gateUrls.get(merge.jobId);
    return {
      jobId: merge.jobId,
      title,
      partial: partials.get(merge.jobId),
      commitMessage: commitMessageFor(merge.jobId, title),
      commitSha: merge.commitSha,
      commitLink: merge.commitSha === null ? null : commitUrl(input.env.TARGET_REPO_URL ?? "", merge.commitSha),
      sessionId: sessions.get(merge.jobId) ?? null,
      sessionLink: workflowUrl,
      gateStatus: gate?.status ?? null,
      gateLink: gate?.url ?? null,
      gateConditions: gate?.conditions ?? [],
      traceIds: traces.get(merge.jobId) ?? [],
    };
  });

  const complications = collectComplications(ordered, finish === undefined, titles);
  const failures = plainFailures(titles, complications);
  const doctor = collectDoctor(ordered);
  const noSafeFix = extractNoSafeFix(ordered);
  const skippedNoSafeFix = extractSkippedNoSafeFix(ordered);
  const hoursOnShift = hoursBetween(admittedAt, dischargedAt);
  const restarts = countRestarts(ordered);
  const restartsDown = restartsDownSeconds(ordered);
  const monitor = buildMonitor(ordered, { admittedAt, dischargedAt, hoursOnShift, restarts });
  const stillFailingFiles = stillFailingTestFiles(ordered);

  return {
    patientName: patientName(input.env),
    admittedAt,
    dischargedAt,
    hoursOnShift,
    restarts,
    restartsDownSeconds: restartsDown,
    logProofPath: input.jsonlPath,
    logProofPaths,
    vitalsRows,
    timeline: renderTimelineText(ordered),
    treatments,
    complications,
    failures,
    doctor,
    planner: plannerTrace(ordered),
    runStamp: input.runStamp ?? null,
    noSafeFix,
    skippedNoSafeFix,
    jobNoSafeFix: jobNoSafeFixEntries(ordered),
    ...(stillFailingFiles === undefined ? {} : { stillFailingFiles }),
    knownNoSafeFix: [...(input.knownNoSafeFix ?? [])],
    monitor,
  };
}

/** The patient's name, from TARGET_REPO_URL — never hardcoded. */
export function patientName(env: NodeJS.ProcessEnv): string {
  return repoNameFromUrl(env.TARGET_REPO_URL ?? "");
}

/** The night's log files: the given list when there is one, else the single jsonlPath. */
function resolveLogProofPaths(input: ChartInput): string[] {
  if (input.logProofPaths !== undefined) {
    return [...input.logProofPaths];
  }
  return input.jsonlPath === null ? [] : [input.jsonlPath];
}

export interface VitalsPair {
  before: VitalsSnapshot | undefined;
  after: VitalsSnapshot | undefined;
}

/**
 * The first triage.vitals is "before"; "after" is the last triage.vitals
 * recorded after the last merge. A night that never re-measured has no
 * "after", and the chart shows that honestly.
 */
export function vitalsBeforeAndAfter(ordered: readonly NightEvent[]): VitalsPair {
  const vitalsEvents = ordered.filter((event) => event.event === "triage.vitals");
  const lastMerge = [...ordered].reverse().find((event) => event.event === "job.merged");
  const beforeEvent = vitalsEvents[0];
  const before = beforeEvent === undefined ? undefined : toVitalsSnapshot(beforeEvent.detail);
  const afterEvents =
    lastMerge === undefined ? [] : vitalsEvents.filter((event) => event.ts > lastMerge.ts);
  const after = afterEvents.length === 0 ? undefined : toVitalsSnapshot(afterEvents.at(-1)!.detail);
  return { before, after };
}

/**
 * The test files of the night's last triage.vitals measurement, but only when
 * that event comes after the night's last job: a job that needed a human
 * while another fix already brought its tests back must not stay on the card
 * as "needs a human". "The last job" is the last logged event that belongs to
 * one: any event with a job, the triage measurements themselves excepted.
 * Undefined when the night logged no measurement after its last job, or no
 * job at all.
 */
export function stillFailingTestFiles(ordered: readonly NightEvent[]): string[] | undefined {
  let lastVitals = -1;
  let lastJob = -1;
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const event = ordered[index];
    if (lastVitals === -1 && event.event === "triage.vitals") {
      lastVitals = index;
    }
    if (lastJob === -1 && event.job !== undefined && event.event !== "triage.vitals") {
      lastJob = index;
    }
    if (lastVitals !== -1 && lastJob !== -1) {
      break;
    }
  }
  if (lastVitals === -1 || lastJob === -1 || lastVitals <= lastJob) {
    return undefined;
  }
  const detail = asRecord(ordered[lastVitals].detail);
  const tests = asRecord(detail?.tests);
  const groups = Array.isArray(tests?.failedGroups) ? tests.failedGroups : [];
  const files: string[] = [];
  for (const group of groups) {
    const file = asRecord(group)?.file;
    if (typeof file === "string" && !files.includes(file)) {
      files.push(file);
    }
  }
  return files;
}

interface MergedJob {
  jobId: string;
  commitSha: string | null;
}

/**
 * Every merged job: from job.merged events first, then from the night's
 * checkpoint records (a crash right after the merge still counts — the
 * checkpoint holds the commit sha even when the event never got written).
 */
export function mergedJobs(
  ordered: readonly NightEvent[],
  records: readonly CheckpointRecord[],
): MergedJob[] {
  const byJob = new Map<string, MergedJob>();
  for (const event of ordered) {
    if (event.event !== "job.merged" || event.job === undefined) {
      continue;
    }
    const sha = detailString(event, "commitSha") ?? null;
    byJob.set(event.job, { jobId: event.job, commitSha: sha });
  }
  for (const record of records) {
    // The night agent's per-job records carry the stored job state; its own
    // "started"/"finished" records have no status and never match here.
    if (record.jobId !== "night" || record.commitSha === undefined) {
      continue;
    }
    const state = asRecord(record.detail);
    if (state?.status !== "merged" || byJob.has(record.step)) {
      continue;
    }
    byJob.set(record.step, { jobId: record.step, commitSha: record.commitSha });
  }
  return [...byJob.values()].sort((left, right) => left.jobId.localeCompare(right.jobId));
}

function commitMessageFor(jobId: string, title: string): string {
  return title === "" ? `merge job ${jobId}` : `merge job ${jobId}: ${title} (gate passed)`;
}

/**
 * Per job, the partial text of its last job.partial event: the note up to the
 * first list of names, "fixed 8 of 10 target tests; 2 still fail". A job
 * without a job.partial event has no entry, so fully fixed jobs stay clean.
 */
export function partialTextByJob(ordered: readonly NightEvent[]): Map<string, string> {
  const byJob = new Map<string, string>();
  for (const event of ordered) {
    if (event.event !== "job.partial" || event.job === undefined) {
      continue;
    }
    const note = detailString(event, "note");
    if (note === undefined) {
      continue;
    }
    byJob.set(event.job, noteHead(note));
  }
  return byJob;
}

/** Cuts a job.partial note at the first list of names: everything before the ": " that opens them. */
function noteHead(note: string): string {
  const cut = note.indexOf(": ");
  return cut === -1 ? note : note.slice(0, cut);
}

interface GateLink {
  status: string | null;
  url: string | null;
  conditions: GateCondition[];
}

/** Per job, the last gate result's status, its analysis link, and conditions. */
export function gateLinks(
  ordered: readonly NightEvent[],
  projectKey: string,
  sonarBaseUrl?: string,
): Map<string, GateLink> {
  const links = new Map<string, GateLink>();
  for (const event of ordered) {
    if (event.event !== "gate.result" || event.job === undefined) {
      continue;
    }
    const detail = asRecord(event.detail);
    const branch = typeof detail?.branch === "string" ? detail.branch : undefined;
    const analysisUrl = typeof detail?.analysisUrl === "string" && detail.analysisUrl !== ""
      ? detail.analysisUrl
      : null;
    const url = analysisUrl ?? sonarDashboardUrl(projectKey, branch, sonarBaseUrl);
    const conditions = Array.isArray(detail?.conditions) ? (detail.conditions as GateCondition[]) : [];
    links.set(event.job, { status: typeof detail?.status === "string" ? detail.status : null, url, conditions });
  }
  return links;
}

function titlesByJob(ordered: readonly NightEvent[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const event of ordered) {
    if (event.event === "job.started" && event.job !== undefined) {
      const title = detailString(event, "title");
      if (title !== undefined) {
        titles.set(event.job, title);
      }
    }
  }
  return titles;
}

/** Per job, the trace ids of its Omega agent calls, in log order, deduplicated. */
export function traceIdsByJob(ordered: readonly NightEvent[]): Map<string, string[]> {
  const byJob = new Map<string, string[]>();
  for (const event of ordered) {
    if (event.job === undefined) {
      continue;
    }
    const traceId = detailString(event, "traceId");
    if (traceId === undefined) {
      continue;
    }
    const list = byJob.get(event.job) ?? [];
    if (!list.includes(traceId)) {
      list.push(traceId);
    }
    byJob.set(event.job, list);
  }
  return byJob;
}

/** The Planner's traced run: the last planner.path event's trace id and path, when the log has one. */
export function plannerTrace(ordered: readonly NightEvent[]): { traceId: string | null; path: string | null } {
  let trace: { traceId: string | null; path: string | null } = { traceId: null, path: null };
  for (const event of ordered) {
    if (event.event !== "planner.path") {
      continue;
    }
    trace = { traceId: detailString(event, "traceId") ?? null, path: detailString(event, "path") ?? null };
  }
  return trace;
}

/** Extracts noSafeFix from the plan.ready event. */
export function extractNoSafeFix(ordered: readonly NightEvent[]): NoSafeFixEntry[] {
  for (const event of ordered) {
    if (event.event !== "plan.ready") {
      continue;
    }
    const detail = event.detail as Record<string, unknown> | undefined;
    if (!detail) continue;
    const noSafeFix = detail.noSafeFix;
    if (Array.isArray(noSafeFix)) {
      return noSafeFix as NoSafeFixEntry[];
    }
  }
  return [];
}

/** Extracts skippedNoSafeFix from the plan.ready event. */
export function extractSkippedNoSafeFix(ordered: readonly NightEvent[]): SkippedNoSafeFixEntry[] {
  for (const event of ordered) {
    if (event.event !== "plan.ready") {
      continue;
    }
    const detail = event.detail as Record<string, unknown> | undefined;
    if (!detail) continue;
    const skippedNoSafeFix = detail.skippedNoSafeFix;
    if (Array.isArray(skippedNoSafeFix)) {
      return skippedNoSafeFix as SkippedNoSafeFixEntry[];
    }
  }
  return [];
}

/**
 * The complications, in the order the chart lists them: rejected fixes,
 * needs-human jobs, time skips, then crashes. One entry per (job, stage)
 * rejection — the last attempt's reasons, with the attempt count when it was
 * retried. Job complications carry the job's title when the log recorded one.
 */
export function collectComplications(
  ordered: readonly NightEvent[],
  unclosed: boolean,
  titles: ReadonlyMap<string, string> = new Map(),
): Complication[] {
  const complications: Complication[] = [];

  const rejections = new Map<string, { job: string; stage: string; reasons: string[]; count: number }>();
  for (const event of ordered) {
    if (event.event !== "job.rejected") {
      continue;
    }
    const stage = detailString(event, "stage") ?? "unknown stage";
    const key = `${event.job ?? "?"}:${stage}`;
    const seen = rejections.get(key);
    rejections.set(key, {
      job: event.job ?? "?",
      stage,
      reasons: detailStringArray(event, "reasons"),
      count: (seen?.count ?? 0) + 1,
    });
  }
  for (const rejection of rejections.values()) {
    const attempts = rejection.count > 1 ? ` (after ${rejection.count} attempts)` : "";
    complications.push({
      kind: "rejected fix",
      job: rejection.job,
      title: titles.get(rejection.job),
      text: `${rejection.job} was rejected at ${rejection.stage}${attempts}: ${rejection.reasons.join("; ") || "no reasons recorded"}`,
    });
  }

  for (const event of ordered) {
    if (event.event !== "job.needs_human") {
      continue;
    }
    const attempts = detailNumber(event, "attempts");
    const reasons = detailStringArray(event, "reasons");
    complications.push({
      kind: "needs a human",
      job: event.job,
      title: event.job === undefined ? undefined : titles.get(event.job),
      text: `${event.job ?? "a job"} needs a human after ${attempts ?? 2} attempts: ${reasons.join("; ") || "no reasons recorded"}`,
    });
  }

  // A job the night skipped because there was no time left for it. The plain
  // reports turn this kind into "skipped: not enough time left in the night".
  for (const event of ordered) {
    if (event.event !== "night.time_left") {
      continue;
    }
    complications.push({
      kind: "skipped",
      job: event.job,
      title: event.job === undefined ? undefined : titles.get(event.job),
      text: `${event.job === undefined ? "" : `${event.job}: `}not enough time left in the night`,
    });
  }

  for (const event of ordered) {
    if (event.event !== "tirion.finished") {
      continue;
    }
    const job = event.job === undefined ? "" : `${event.job}: `;
    if (detailBoolean(event, "timedOut") === true) {
      const seconds = Math.round((detailNumber(event, "duration") ?? 0) / 1000);
      complications.push({ kind: "crash", job: event.job, text: `${job}Tirion timed out after ${seconds}s` });
    } else if (detailBoolean(event, "promptedForInput") === true) {
      complications.push({ kind: "crash", job: event.job, text: `${job}Tirion stopped to ask a human for input` });
    } else {
      const exitCode = detailNumber(event, "exitCode");
      if (exitCode !== undefined && exitCode !== 0) {
        complications.push({
          kind: "crash",
          job: event.job,
          title: event.job === undefined ? undefined : titles.get(event.job),
          text: `${job}Tirion exited with code ${exitCode}`,
        });
      }
    }
  }
  if (unclosed) {
    complications.push({ kind: "crash", text: "the log ends without night.finished: the night never closed cleanly" });
  }
  return complications;
}

/** "What failed", stated plainly: one sentence per job that had complications. A job the night only skipped is not a failure. */
export function plainFailures(
  titles: ReadonlyMap<string, string>,
  complications: readonly Complication[],
): string[] {
  const byJob = new Map<string, string[]>();
  for (const complication of complications) {
    if (complication.job === undefined || complication.kind === "skipped") {
      continue;
    }
    const list = byJob.get(complication.job) ?? [];
    list.push(complication.text);
    byJob.set(complication.job, list);
  }
  const failures = [...byJob.entries()].map(([job, texts]) => {
    const title = titles.get(job);
    const subject = title === undefined ? job : `${job} (${title})`;
    return `${subject} failed: ${texts.join("; ")}.`;
  });
  return failures.length === 0 ? ["Nothing failed."] : failures;
}

/**
 * "Needs a doctor": the needs-human jobs, and anything the gate still
 * reports — the last failing gate result per job, with its failing conditions.
 */
export function collectDoctor(ordered: readonly NightEvent[]): string[] {
  const items: string[] = [];
  for (const event of ordered) {
    if (event.event !== "job.needs_human") {
      continue;
    }
    const attempts = detailNumber(event, "attempts");
    const reasons = detailStringArray(event, "reasons");
    items.push(
      `${event.job ?? "a job"} needs a human${attempts === undefined ? "" : ` after ${attempts} attempts`}: ${reasons.join("; ") || "no reasons recorded"}`,
    );
  }

  const reported = new Map<string, string>();
  for (const event of ordered) {
    if (event.event !== "gate.result" || event.job === undefined || detailBoolean(event, "passed") !== false) {
      continue;
    }
    const detail = asRecord(event.detail);
    const conditions = Array.isArray(detail?.failingConditions) ? detail.failingConditions : [];
    const findings = conditions
      .map((condition) => gateConditionText(condition))
      .filter((text): text is string => text !== null);
    const text = findings.length > 0
      ? `the gate still reports on ${event.job}: ${findings.join("; ")}`
      : `the gate still reports on ${event.job}: ${(typeof detail?.reasons === "object" && detail.reasons !== null && Array.isArray(detail.reasons)
          ? detail.reasons.filter((reason): reason is string => typeof reason === "string")
          : []
        ).join("; ") || "the quality gate did not pass"}`;
    reported.set(event.job, text);
  }
  items.push(...reported.values());
  return items;
}

function gateConditionText(condition: unknown): string | null {
  if (typeof condition !== "object" || condition === null) {
    return null;
  }
  const record = condition as Record<string, unknown>;
  const name = typeof record.metricName === "string" ? record.metricName : typeof record.metricKey === "string" ? record.metricKey : null;
  const actual = typeof record.actual === "string" ? record.actual : null;
  const comparator = typeof record.comparator === "string" ? record.comparator : null;
  const expected = typeof record.expected === "string" ? record.expected : null;
  if (name === null) {
    return null;
  }
  const parts = [name];
  if (actual !== null) {
    parts.push(actual);
  }
  if (comparator !== null && expected !== null) {
    parts.push(comparator, expected);
  }
  return parts.join(" ");
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
