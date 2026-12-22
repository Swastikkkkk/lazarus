/**
 * The Night Nurse's rounds: read a finished night's files, write the morning
 * report.
 *
 * Inputs, all from the night's run directory:
 * - runs/<run-start>.jsonl — the event log. A night that ran in more than one
 *   leg also includes every other runs/*.jsonl whose night.started carries the
 *   same runId; those files are charted together as one night, in time order.
 * - runs/state/night.json — the checkpoint state,
 * - runs/state/tirion-sessions.json — which Tirion session did each job,
 * - runs/<run-start>/ — the Tirion answer files (their paths are cited).
 *
 * Outputs: reports/morning-<UTC date of the night start>.md and .html.
 */

import { promises as fs } from "node:fs";
import path from "node:path";
import { CheckpointStore, type CheckpointRecord } from "../state/checkpoint-store.js";
import { recordLessons, type Lesson, type LessonStage } from "../memory/lessons.js";
import { readNoSafeFixEntries } from "../memory/no-safe-fix.js";
import { buildMorningModel, type MorningModel } from "./chart.js";
import { detailString, detailStringArray, mergeNightEvents, nightStart, parseNightEvents, runIdOfNight, type NightEvent } from "./events.js";
import { renderChartHtml } from "./html.js";
import { renderMorningMarkdown } from "./markdown.js";
import { sessionIdsByJob } from "./sessions.js";
import { utcDateFromStamp } from "./events.js";
import { runNurseAgent, type NurseAgentResult, type NurseNote } from "./nurse-agent.js";
import type { OmegaAgentRunner } from "../agents/planner.js";

export interface MorningOptions {
  env?: NodeJS.ProcessEnv;
  /** Directory holding runs/<run-start>.jsonl and runs/state/. Defaults to runs. */
  runsDir?: string;
  /** The run to chart; defaults to the latest run in runsDir. */
  runStamp?: string;
  /** Where the reports are written. Defaults to reports. */
  reportsDir?: string;
  /** SonarQube base URL override, for tests only. */
  sonarBaseUrl?: string;
  /** Nurse agent runner override, for tests only. */
  nurseRunner?: OmegaAgentRunner;
  /** Fetch override for the nurse's model provider, for tests only. */
  nurseFetch?: typeof fetch;
}

export interface MorningResult {
  runStamp: string;
  date: string;
  markdownPath: string;
  htmlPath: string;
  model: MorningModel;
  /** How many lessons this night's failing jobs left for the next night's plan. */
  lessonsRecorded: number;
  /** The nurse's note and which path produced it. */
  nurse: { note: NurseNote; path: import("./nurse-agent.js").NursePath; reason: string };
}

/**
 * Writes the morning report for one night. Throws only when the night cannot
 * be charted at all (no log found); a partial or crashed night is charted as
 * it stands, honestly.
 */
export async function writeMorningReport(options: MorningOptions = {}): Promise<MorningResult> {
  const env = options.env ?? process.env;
  const runsDir = path.resolve(options.runsDir ?? "runs");
  const runStamp = options.runStamp ?? (await latestRunStamp(runsDir));
  if (runStamp === undefined) {
    throw new Error(`no night log found in ${runsDir}: expected runs/<run-start>.jsonl files`);
  }
  const jsonlPath = path.join(runsDir, `${runStamp}.jsonl`);

  const night = await readWholeNight(
    runsDir,
    runStamp,
    jsonlPath,
    parseNightEvents(await fs.readFile(jsonlPath, "utf8")),
  );
  const events = night.events;
  const checkpointRecords = await readCheckpointRecords(runsDir, events);
  const sessionIds = await readSessionIds(runsDir);

  const date = reportDate(events, runStamp);
  const knownNoSafeFix = await readNoSafeFixEntries({ stateDir: lessonsStateDir(env, runsDir) });
  const model = buildMorningModel({
    events,
    checkpointRecords,
    sessionIds,
    knownNoSafeFix,
    env,
    jsonlPath: night.files.at(0) ?? null,
    logProofPaths: night.files,
    runStamp,
    ...(options.sonarBaseUrl === undefined ? {} : { sonarBaseUrl: options.sonarBaseUrl }),
  });

  // Run the nurse agent to generate the nurse's note
  const nurseResult = await runNurseAgent(model, {
    runAgent: options.nurseRunner,
    env: options.env,
    fetch: options.nurseFetch,
  });

  const reportsDir = path.resolve(options.reportsDir ?? "reports");
  await fs.mkdir(reportsDir, { recursive: true });
  const markdownPath = path.join(reportsDir, `morning-${date}.md`);
  const htmlPath = path.join(reportsDir, `morning-${date}.html`);
  await fs.writeFile(markdownPath, renderMorningMarkdown(model, nurseResult.note, nurseResult.path, nurseResult.reason), "utf8");
  await fs.writeFile(htmlPath, renderChartHtml(model, nurseResult.note, nurseResult.path, nurseResult.reason), "utf8");
  const lessonsRecorded = await recordNightLessons(
    events,
    runIdOfNight(events) ?? `night-${date}`,
    lessonsStateDir(env, runsDir),
  );
  return {
    runStamp,
    date,
    markdownPath,
    htmlPath,
    model,
    lessonsRecorded,
    nurse: { note: nurseResult.note, path: nurseResult.path, reason: nurseResult.reason },
  };
}

/**
 * The UTC date of the night start: the timestamp of the first logged event,
 * falling back to the run stamp's own date.
 */
export function reportDate(events: ReturnType<typeof parseNightEvents>, runStamp: string): string {
  const start = nightStart(events);
  const fromEvents = (start?.ts ?? [...events].sort((a, b) => a.ts.localeCompare(b.ts))[0]?.ts)?.slice(0, 10);
  return fromEvents ?? utcDateFromStamp(runStamp) ?? "unknown-date";
}

/** Every run stamp in runsDir, oldest first: runs/<YYYY-MM-DDTHH-MM-SSZ>.jsonl sorts by name. */
export async function listRunStamps(runsDir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = await fs.readdir(runsDir);
  } catch {
    return [];
  }
  const stamps: string[] = [];
  for (const entry of entries) {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.jsonl$/.test(entry)) {
      stamps.push(entry.slice(0, -".jsonl".length));
    }
  }
  return stamps.sort((a, b) => a.localeCompare(b));
}

/** The newest run's stamp: runs/<YYYY-MM-DDTHH-MM-SSZ>.jsonl sorts by name. */
export async function latestRunStamp(runsDir: string): Promise<string | undefined> {
  return (await listRunStamps(runsDir)).at(-1);
}

/** One whole night: the events of every log file the night wrote, merged. */
interface NightLog {
  /** All the night's events in time order, from every file the night ran in. */
  events: NightEvent[];
  /** The night's log file paths, in the order the files ran. */
  files: string[];
}

/**
 * Reads one whole night: the charted file plus every other runs/*.jsonl whose
 * night.started carries the same runId, merged into one event stream in time
 * order. A log that names no runId, or the only file of its night, is charted
 * on its own, exactly as a single-file night.
 */
async function readWholeNight(
  runsDir: string,
  runStamp: string,
  chartedPath: string,
  chartedEvents: NightEvent[],
): Promise<NightLog> {
  const runId = runIdOfNight(chartedEvents);
  if (runId === undefined) {
    return { events: chartedEvents, files: [chartedPath] };
  }
  const files: { stamp: string; path: string; events: NightEvent[] }[] = [];
  for (const stamp of await listRunStamps(runsDir)) {
    const filePath = path.join(runsDir, `${stamp}.jsonl`);
    const events = filePath === chartedPath ? chartedEvents : await readNightEvents(filePath);
    if (events !== undefined && runIdOfNight(events) === runId) {
      files.push({ stamp, path: filePath, events });
    }
  }
  // The charted file is part of the night by definition, even when the
  // directory scan somehow missed it.
  if (!files.some((file) => file.path === chartedPath)) {
    files.push({ stamp: runStamp, path: chartedPath, events: chartedEvents });
  }
  files.sort((left, right) => left.stamp.localeCompare(right.stamp));
  if (files.length === 1) {
    return { events: files[0].events, files: [files[0].path] };
  }
  return {
    events: mergeNightEvents(files.map((file) => file.events)),
    files: files.map((file) => file.path),
  };
}

/** One log file's events, or undefined when the file cannot be read. */
async function readNightEvents(filePath: string): Promise<NightEvent[] | undefined> {
  try {
    return parseNightEvents(await fs.readFile(filePath, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * The night's checkpoint records, loaded through the same store the night
 * wrote. The run id comes from the night.started event; without one, the
 * store is read with the default night-<date> id. A missing or unreadable
 * state file means no checkpoint facts, not a failed report.
 */
async function readCheckpointRecords(
  runsDir: string,
  events: ReturnType<typeof parseNightEvents>,
): Promise<CheckpointRecord[]> {
  const started = nightStart(events);
  const runId = runIdOfNight(events) ?? `night-${(started?.ts ?? new Date().toISOString()).slice(0, 10)}`;
  try {
    const store = await CheckpointStore.open({
      statePath: path.join(runsDir, "state", "night.json"),
      runId,
      onRecoveryIssue: () => {},
    });
    return await store.load();
  } catch {
    return [];
  }
}

/** The Tirion session ids per job, from Omega's file session store. */
async function readSessionIds(runsDir: string): Promise<Map<string, string>> {
  try {
    const raw = await fs.readFile(path.join(runsDir, "state", "tirion-sessions.json"), "utf8");
    return sessionIdsByJob(raw);
  } catch {
    return new Map();
  }
}

/** Where lessons live: LAZARUS_STATE_DIR when set, else the night's own state directory. */
function lessonsStateDir(env: NodeJS.ProcessEnv, runsDir: string): string {
  const configured = (env.LAZARUS_STATE_DIR ?? "").trim();
  return configured === "" ? path.join(runsDir, "state") : configured;
}

/**
 * Turns the night's rejected and needs-human events into lessons for the next
 * night's plan. A failure to record is logged once to stderr and never fails
 * the report.
 */
async function recordNightLessons(
  events: readonly NightEvent[],
  nightId: string,
  stateDir: string,
): Promise<number> {
  try {
    return await recordLessons(buildLessons(events, nightId), { stateDir });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`nurse: could not record lessons: ${message}\n`);
    return 0;
  }
}

/** One lesson per failing job, built from that job's last rejected or needs-human event. */
function buildLessons(events: readonly NightEvent[], nightId: string): Lesson[] {
  const lastByJob = new Map<string, NightEvent>();
  for (const event of events) {
    if ((event.event === "job.rejected" || event.event === "job.needs_human") && event.job !== undefined) {
      lastByJob.set(event.job, event);
    }
  }
  return [...lastByJob].map(([jobId, event]) => ({
    jobId,
    kind: lessonKind(events, jobId),
    stage: lessonStage(event),
    reasons: lessonReasons(event),
    nightId,
    timestamp: event.ts,
  }));
}

/** The job's concern from the planner.path or job events when any names one, else "unknown". */
function lessonKind(events: readonly NightEvent[], jobId: string): string {
  for (const event of events) {
    if (event.event !== "planner.path" && event.job !== jobId) {
      continue;
    }
    const detail = event.detail;
    if (typeof detail !== "object" || detail === null) {
      continue;
    }
    for (const key of ["concern", "kind"]) {
      const value = (detail as Record<string, unknown>)[key];
      if (typeof value === "string" && value !== "") {
        return value;
      }
    }
  }
  return "unknown";
}

/** Maps the event's stage onto the lesson vocabulary; anything else is the Surgeon's. */
function lessonStage(event: NightEvent): LessonStage {
  const stage = detailString(event, "stage");
  if (stage === "verification") {
    return "verifier";
  }
  if (stage === "policy" || stage === "gate" || stage === "surgeon" || stage === "merge") {
    return stage;
  }
  return "surgeon";
}

/** The event's reasons, each cut to 200 characters, at most five. */
function lessonReasons(event: NightEvent): string[] {
  return detailStringArray(event, "reasons")
    .slice(0, 5)
    .map((reason) => reason.slice(0, 200));
}
