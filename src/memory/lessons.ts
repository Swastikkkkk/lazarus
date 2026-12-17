/**
 * Lessons carried between nights: what failed, at which stage, and why.
 *
 * Backed by omega-memory's `ActionEpisodeLedger` over a `FileMemoryStore`
 * under the same run-state directory the checkpoint store uses
 * (`runs/state/lessons.json` by default). One ActionEpisode per rejected or
 * needs-human job; the lesson fields ride in the episode's goal as JSON so a
 * fresh process can read them back exactly, and the short summary stays in
 * the resolution. Only short reason text is ever stored: no secrets, no
 * diffs, no file contents.
 */

import path from "node:path";
import { FileMemoryStore } from "@future-agi/omega-memory";
import {
  ActionEpisodeLedger,
  type LivingTenantBinding,
} from "@future-agi/omega-memory";

/** The stage a job was rejected at. */
export type LessonStage = "policy" | "verifier" | "gate" | "surgeon" | "merge";

/** One rejected or needs-human job, remembered for the next night. */
export interface Lesson {
  jobId: string;
  kind: string;
  stage: LessonStage;
  /** Short reason text only — never secrets, diffs or file contents. */
  reasons: string[];
  nightId: string;
  timestamp: string;
}

export interface LessonsOptions {
  /** Where lessons.json lives. Defaults to the checkpoint store's base directory. */
  stateDir?: string;
  /** Clock, injectable for tests. */
  now?: () => Date;
}

export interface RecordLessonsOptions extends LessonsOptions {
  /** The night id to stamp the lessons with (e.g. "night-2026-07-14"). */
  nightId?: string;
}

const LESSONS_TAG = "lazarus-lesson";
const DEFAULT_STATE_DIR = path.join("runs", "state");
const TENANT: LivingTenantBinding = { workspaceId: "lazarus", agentId: "nurse" };

function lessonsPath(stateDir: string): string {
  return path.join(stateDir, "lessons.json");
}

/** Open a ledger over the on-disk lessons file; the file need not exist yet. */
export function openLessonsLedger(options: LessonsOptions = {}): ActionEpisodeLedger {
  const stateDir = options.stateDir ?? DEFAULT_STATE_DIR;
  const store = new FileMemoryStore(lessonsPath(stateDir));
  const now = options.now ?? (() => new Date());
  return new ActionEpisodeLedger(store, TENANT, { now: () => now().toISOString() });
}

/**
 * Record one lesson per unmerged job. Episodes are id-deduplicated
 * (`<nightId>:<jobId>`), so recording the same night twice is safe.
 */
export async function recordLessons(
  lessons: readonly Lesson[],
  options: RecordLessonsOptions = {},
): Promise<number> {
  if (lessons.length === 0) {
    return 0;
  }
  const ledger = openLessonsLedger(options);
  let recorded = 0;
  for (const lesson of lessons) {
    const episodeId = `${lesson.nightId}:${lesson.jobId}`;
    await ledger.recordEpisode({
      episodeId,
      goal: JSON.stringify(lesson),
      actions: [
        {
          tool: "lazarus.nurse",
          argsSummary: `${lesson.stage} rejected job ${lesson.jobId} (${lesson.kind})`,
          status: "error",
          errorMessage: lesson.reasons[0] ?? `rejected at ${lesson.stage}`,
          outputSummary: lesson.reasons.join("; "),
        },
      ],
      outcome: "failure",
      resolution: `job ${lesson.jobId} (${lesson.kind}) failed at ${lesson.stage}: ${lesson.reasons.join("; ")}`,
      startedAt: lesson.timestamp,
      finishedAt: lesson.timestamp,
      tags: [LESSONS_TAG, lesson.stage, lesson.nightId],
      sessionId: lesson.nightId,
    });
    recorded += 1;
  }
  return recorded;
}

/** A lesson parsed from an episode's goal, or undefined when unparseable. */
function lessonFromGoal(goal: string): Lesson | undefined {
  try {
    const parsed: unknown = JSON.parse(goal);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as Lesson).jobId === "string" &&
      typeof (parsed as Lesson).kind === "string" &&
      typeof (parsed as Lesson).stage === "string" &&
      Array.isArray((parsed as Lesson).reasons) &&
      typeof (parsed as Lesson).nightId === "string" &&
      typeof (parsed as Lesson).timestamp === "string"
    ) {
      return parsed as Lesson;
    }
  } catch {
    // Not one of ours; skip it.
  }
  return undefined;
}

/**
 * Read the most recent lessons, newest first. A missing or empty ledger is
 * no lessons, not an error.
 */
export async function readLessons(
  limit: number,
  options: LessonsOptions = {},
): Promise<Lesson[]> {
  const ledger = openLessonsLedger(options);
  const episodes = await ledger.listEpisodes({ limit: Math.max(0, limit) });
  const lessons: Lesson[] = [];
  for (const episode of [...episodes].reverse()) {
    const lesson = lessonFromGoal(episode.goal);
    if (lesson !== undefined) {
      lessons.push(lesson);
    }
  }
  return lessons;
}
