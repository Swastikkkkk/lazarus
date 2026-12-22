/**
 * Reading the night's JSONL event log.
 *
 * The Night Nurse never re-runs the night: it reads the log the night crew
 * already wrote (runs/<run-start>.jsonl, one JSON object per line) and turns
 * it into the chart. Everything here is pure string and list work, so it is
 * testable from fixture text without files.
 */

/** One parsed line of the night's JSONL log, with its file position kept. */
export interface NightEvent {
  /** ISO timestamp the logger stamped the event with. */
  ts: string;
  agent: string;
  event: string;
  job?: string;
  detail?: unknown;
  /** Position in the file (0-based), so equal timestamps keep their log order. */
  index: number;
}

/**
 * Parses JSONL text into events. Blank lines and lines that are not JSON
 * objects are skipped: a torn last line (a kill mid-write) must not cost the
 * nurse the whole night. Returns [] for empty or unparseable input.
 */
export function parseNightEvents(raw: string): NightEvent[] {
  const events: NightEvent[] = [];
  const lines = raw.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    if (line === "") {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      continue;
    }
    const record = parsed as Record<string, unknown>;
    const ts = typeof record.ts === "string" ? record.ts : "";
    const agent = typeof record.agent === "string" ? record.agent : "";
    const event = typeof record.event === "string" ? record.event : "";
    if (ts === "" || agent === "" || event === "") {
      continue;
    }
    const night: NightEvent = { ts, agent, event, index: events.length };
    if (typeof record.job === "string" && record.job !== "") {
      night.job = record.job;
    }
    if (record.detail !== undefined) {
      night.detail = record.detail;
    }
    events.push(night);
  }
  return events;
}

/**
 * The events in chart order: by timestamp, and by file position for events
 * that share one (the logger wrote several in the same millisecond). Stable
 * and deterministic: the same log always gives the same timeline.
 */
export function eventsInOrder(events: readonly NightEvent[]): NightEvent[] {
  return [...events].sort((left, right) => {
    const byTs = left.ts.localeCompare(right.ts);
    return byTs !== 0 ? byTs : left.index - right.index;
  });
}

/** The first night.started event, or undefined when the log has none. */
export function nightStart(events: readonly NightEvent[]): NightEvent | undefined {
  return events.find((event) => event.event === "night.started");
}

/**
 * The run id the night's files share: the runId of the night.started event's
 * detail. Undefined when the log names no run, so the nurse charts that file
 * on its own, as a single-file night.
 */
export function runIdOfNight(events: readonly NightEvent[]): string | undefined {
  const detail = nightStart(events)?.detail;
  return typeof detail === "object" && detail !== null && typeof (detail as { runId?: unknown }).runId === "string"
    ? (detail as { runId: string }).runId
    : undefined;
}

/**
 * Merges the event lists of one night's log files, given in the order the
 * files ran, into one list. Events are renumbered so eventsInOrder sorts the
 * whole night by time, keeping each file's own order inside equal timestamps.
 */
export function mergeNightEvents(files: readonly (readonly NightEvent[])[]): NightEvent[] {
  const merged: NightEvent[] = [];
  for (const events of files) {
    for (const event of events) {
      merged.push({ ...event, index: merged.length });
    }
  }
  return merged;
}

/** The night.finished event, or undefined when the night never closed cleanly. */
export function nightFinish(events: readonly NightEvent[]): NightEvent | undefined {
  return [...events].reverse().find((event) => event.event === "night.finished");
}

/**
 * How many restarts the night survived: the count of night.resumed events.
 * The number links to the log file itself, which is its proof.
 */
export function countRestarts(events: readonly NightEvent[]): number {
  return events.filter((event) => event.event === "night.resumed").length;
}

/**
 * The total seconds of the gaps the night stated: the sum of the
 * sinceLastEventSeconds of every night.resumed event. Null when no resumed
 * event states a finite number, so the reports never invent a gap the log
 * never stated.
 */
export function restartsDownSeconds(events: readonly NightEvent[]): number | null {
  let total: number | null = null;
  for (const event of events) {
    if (event.event !== "night.resumed") {
      continue;
    }
    const seconds = detailNumber(event, "sinceLastEventSeconds");
    if (seconds === undefined) {
      continue;
    }
    total = (total ?? 0) + seconds;
  }
  return total;
}

/**
 * The night's start time: the first event's timestamp (the logger writes it
 * for every line), falling back to the run stamp "2026-12-19T21-04-11Z".
 */
export function nightStartedAt(events: readonly NightEvent[], runStamp?: string): string | undefined {
  const ordered = eventsInOrder(events);
  const first = ordered[0];
  if (first !== undefined && !Number.isNaN(Date.parse(first.ts))) {
    return first.ts;
  }
  return startedAtFromStamp(runStamp);
}

/** Reads the UTC date from a run stamp like 2026-12-19T21-04-11Z. */
export function utcDateFromStamp(runStamp: string): string | undefined {
  const match = /^(\d{4}-\d{2}-\d{2})T/.exec(runStamp);
  return match?.[1];
}

/** A run stamp back into an ISO timestamp, so a stamp-only report still has a start time. */
function startedAtFromStamp(runStamp: string | undefined): string | undefined {
  if (runStamp === undefined) {
    return undefined;
  }
  const date = utcDateFromStamp(runStamp);
  const time = /^T(\d{2})-(\d{2})-(\d{2})Z$/.exec(runStamp.slice(10));
  if (date === undefined || time === null) {
    return undefined;
  }
  return `${date}T${time[1]}:${time[2]}:${time[3]}.000Z`;
}

/** Hours between two ISO timestamps, or null when either is missing or invalid. */
export function hoursBetween(startIso: string | null | undefined, endIso: string | null | undefined): number | null {
  if (startIso == null || endIso == null) {
    return null;
  }
  const start = Date.parse(startIso);
  const end = Date.parse(endIso);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) {
    return null;
  }
  return Math.round(((end - start) / 3_600_000) * 10) / 10;
}

/** A detail value as a string field, when it holds one. */
export function detailString(event: NightEvent, key: string): string | undefined {
  const detail = event.detail;
  if (typeof detail !== "object" || detail === null) {
    return undefined;
  }
  const value = (detail as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** A detail value as a number field, when it holds one. */
export function detailNumber(event: NightEvent, key: string): number | undefined {
  const detail = event.detail;
  if (typeof detail !== "object" || detail === null) {
    return undefined;
  }
  const value = (detail as Record<string, unknown>)[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A detail value as a boolean field, when it holds one. */
export function detailBoolean(event: NightEvent, key: string): boolean | undefined {
  const detail = event.detail;
  if (typeof detail !== "object" || detail === null) {
    return undefined;
  }
  const value = (detail as Record<string, unknown>)[key];
  return typeof value === "boolean" ? value : undefined;
}

/** A detail value as a string array, when it holds one. */
export function detailStringArray(event: NightEvent, key: string): string[] {
  const detail = event.detail;
  if (typeof detail !== "object" || detail === null) {
    return [];
  }
  const value = (detail as Record<string, unknown>)[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** A job the Surgeon correctly refused to change, from a job.no_safe_fix event. */
export interface JobNoSafeFixEntry {
  jobId: string;
  /** The job's title from its job.started event, when the log recorded one. */
  title?: string;
  /** The Surgeon's "no safe fix: ..." line. */
  reason: string;
}

/**
 * The jobs the Surgeon refused as unsafe, in log order, each with the title
 * its job.started event carried. A correct refusal is not a failure: the
 * chart lists these under "No safe fix", never under the problem sections.
 */
export function jobNoSafeFixEntries(ordered: readonly NightEvent[]): JobNoSafeFixEntry[] {
  const titles = new Map<string, string>();
  for (const event of ordered) {
    if (event.event !== "job.started" || event.job === undefined) {
      continue;
    }
    const title = detailString(event, "title");
    if (title !== undefined) {
      titles.set(event.job, title);
    }
  }
  const entries: JobNoSafeFixEntry[] = [];
  for (const event of ordered) {
    if (event.event !== "job.no_safe_fix") {
      continue;
    }
    const jobId = event.job ?? detailString(event, "jobId") ?? "";
    const reason = detailString(event, "reason");
    if (jobId === "" || reason === undefined) {
      continue;
    }
    const title = titles.get(jobId);
    entries.push(title === undefined ? { jobId, reason } : { jobId, title, reason });
  }
  return entries;
}
