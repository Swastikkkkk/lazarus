/**
 * The timeline script: the night's JSONL as a readable line per event.
 *
 * Every line carries the time, the agent, the event, the job and the result.
 * Crashes and resumes are shown explicitly (RESUMED / CRASH), not smoothed
 * over. Pure text in, pure text out.
 */

import {
  detailBoolean,
  detailNumber,
  detailString,
  detailStringArray,
  eventsInOrder,
  type NightEvent,
} from "./events.js";

/** The mark prefixes the timeline shows for the two kinds of bad night. */
export const RESUMED_MARK = "RESUMED";
export const CRASH_MARK = "CRASH";

/** Renders the whole night as one readable timeline block (no trailing newline). */
export function renderTimelineText(events: readonly NightEvent[]): string {
  return eventsInOrder(events).map(describeEventLine).join("\n");
}

/** One timeline line: "21:04:11 surgeon   tirion.finished [J07] CRASH: ...". */
export function describeEventLine(event: NightEvent): string {
  const time = clockTime(event.ts);
  const job = event.job === undefined ? "" : ` [${event.job}]`;
  return `${time} ${event.agent.padEnd(8)} ${event.event}${job} ${describeEvent(event)}`.trimEnd();
}

/** HH:MM:SS in UTC, or the raw timestamp when it cannot be parsed. */
export function clockTime(ts: string): string {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) {
    return ts;
  }
  return date.toISOString().slice(11, 19);
}

/**
 * The result part of one timeline line. Unknown events fall back to a compact
 * detail dump so nothing is silently dropped from the chart.
 */
export function describeEvent(event: NightEvent): string {
  switch (event.event) {
    case "night.started":
      return `night opened for ${detailString(event, "targetBranch") ?? "the target branch"}`;
    case "night.resumed":
      return `${RESUMED_MARK}: ${detailString(event, "message") ?? "state picked up from disk"}`;
    case "night.finished": {
      const reason = detailString(event, "reason") ?? "done";
      const merged = detailNumber(event, "jobsMerged");
      const needsHuman = detailNumber(event, "jobsNeedsHuman");
      return `night closed: ${reason}, ${merged ?? 0} merged, ${needsHuman ?? 0} needs-human`;
    }
    case "triage.vitals":
      return triageSummary(event);
    case "triage.step.started":
      return `admission step ${detailString(event, "step") ?? "?"} started`;
    case "triage.step.finished":
      return `admission step ${detailString(event, "step") ?? "?"} done`;
    case "triage.step.skipped":
      return `admission step ${detailString(event, "step") ?? "?"} already done, skipped`;
    case "triage.step.failed":
      return `admission step ${detailString(event, "step") ?? "?"} failed: ${detailString(event, "error") ?? "unknown error"}`;
    case "plan.step.started":
      return "planning started";
    case "plan.step.finished":
      return "planning done";
    case "plan.step.skipped":
      return "planning already done, skipped";
    case "plan.step.failed":
      return `planning failed: ${detailString(event, "error") ?? "unknown error"}`;
    case "plan.ready": {
      const jobs = detailNumber(event, "jobCount");
      const dropped = detailNumber(event, "droppedCount");
      return `treatment plan ready: ${jobs ?? 0} jobs${dropped ? `, ${dropped} findings left over` : ""}`;
    }
    case "job.started":
      return `started: ${detailString(event, "title") ?? "no title"}`;
    case "surgeon.started":
      return `worktree on branch ${detailString(event, "branch") ?? "?"}`;
    case "tirion.finished":
      return tirionResult(event);
    case "tests.result": {
      // The Verifier logs the vitest-style totals nested under tests.
      const detail = asRecord(event.detail);
      const tests = detail === undefined ? undefined : asRecord(detail.tests);
      const passedCount = asNumber(tests?.passed) ?? 0;
      const failedCount = asNumber(tests?.failed) ?? 0;
      const coverage = asNumber(detail?.coverage);
      return detail?.passed === true
        ? `tests passed: ${passedCount} passed, ${failedCount} failed${coverage === null ? "" : `, coverage ${coverage}%`}`
        : `tests FAILED: ${reasonList(event) || `exit code ${asNumber(detail?.exitCode) === null ? "?" : String(asNumber(detail?.exitCode))}`}`;
    }
    case "gate.result":
      return detailBoolean(event, "passed") === true
        ? `quality gate ${detailString(event, "status") ?? "OK"}`
        : `quality gate ${detailString(event, "status") ?? "FAILED"}: ${reasonList(event)}`;
    case "job.rejected":
      return `REJECTED at ${detailString(event, "stage") ?? "unknown stage"}: ${reasonList(event)}`;
    case "job.needs_human":
      return `NEEDS HUMAN after ${detailNumber(event, "attempts") ?? 2} attempts: ${reasonList(event)}`;
    case "job.merged": {
      const sha = detailString(event, "commitSha");
      const pushed = detailBoolean(event, "pushed") === true;
      return `merged${sha === undefined ? "" : ` as ${shortSha(sha)}`}${pushed ? " and pushed" : ""}`;
    }
    case "job.partial": {
      const note = detailString(event, "note");
      return note === undefined ? "partly fixed" : `partly fixed: ${note}`;
    }
    default:
      return compactDetail(event.detail);
  }
}

function triageSummary(event: NightEvent): string {
  const detail = event.detail;
  if (typeof detail !== "object" || detail === null) {
    return "vitals recorded";
  }
  const vitals = detail as Record<string, unknown>;
  const build = asRecord(vitals.build);
  const tests = asRecord(vitals.tests);
  const audit = asRecord(vitals.audit);
  const outdated = asRecord(vitals.outdated);
  const parts = [
    `build ${build?.ok === true ? "passing" : build?.ok === false ? "failing" : "unknown"}`,
  ];
  if (tests !== undefined) {
    parts.push(`tests ${asNumber(tests.passed)} passed / ${asNumber(tests.failed)} failed`);
  }
  if (audit !== undefined) {
    const counts = asRecord(audit.counts);
    const total =
      counts === undefined
        ? 0
        : (asNumber(counts.info) ?? 0) +
          (asNumber(counts.low) ?? 0) +
          (asNumber(counts.moderate) ?? 0) +
          (asNumber(counts.high) ?? 0) +
          (asNumber(counts.critical) ?? 0);
    parts.push(`audit ${total} findings`);
  }
  if (outdated !== undefined) {
    parts.push(`${asNumber(outdated.count) ?? 0} outdated deps`);
  }
  return `vitals recorded: ${parts.join(", ")}`;
}

function tirionResult(event: NightEvent): string {
  if (detailBoolean(event, "timedOut") === true) {
    const seconds = Math.round((detailNumber(event, "duration") ?? 0) / 1000);
    return `${CRASH_MARK}: Tirion timed out after ${seconds}s`;
  }
  if (detailBoolean(event, "promptedForInput") === true) {
    return `${CRASH_MARK}: Tirion stopped to ask a human for input`;
  }
  const exitCode = detailNumber(event, "exitCode");
  if (exitCode !== undefined && exitCode !== 0) {
    return `${CRASH_MARK}: Tirion exited with code ${exitCode}`;
  }
  const seconds = Math.round((detailNumber(event, "duration") ?? 0) / 1000);
  return `Tirion finished in ${seconds}s`;
}

function reasonList(event: NightEvent): string {
  return detailStringArray(event, "reasons").join("; ");
}

function shortSha(sha: string): string {
  return sha.length > 10 ? sha.slice(0, 10) : sha;
}

function compactDetail(detail: unknown): string {
  if (detail === undefined) {
    return "";
  }
  let text: string;
  try {
    text = JSON.stringify(detail);
  } catch {
    text = String(detail);
  }
  return text.length > 120 ? `${text.slice(0, 117)}...` : text;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
