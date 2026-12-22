import type { Job } from "./agents/planner.js";
import type { PatientVitals } from "./agents/triage.js";

/**
 * Fix rounds: the loop that keeps treating the patient after the first plan.
 *
 * Each round reuses its saved jobs when there are any (a resumed night), or
 * triages, plans, drops the jobs whose done condition an earlier round
 * already satisfied and renumbers the rest past every id the night has used.
 * Then every job runs, a second pass takes over the round's jobs, and the
 * round is logged as finished. A round's plan is checkpointed under the jobId
 * "rounds" with the step "round-<n>" and the jobs as data, so a resumed
 * night reuses the same jobs instead of planning again.
 *
 * This module is pure orchestration: every dependency is injected, so it
 * never imports the night loop, the checkpoint store or the logger.
 */

/** The checkpoint jobId a round's plan is saved under. */
export const ROUNDS_JOB_ID = "rounds";

/** The checkpoint step name of round <n>: "round-<n>". */
export function roundStepName(round: number): string {
  return `round-${round}`;
}

/** A done condition compared case-insensitively and trimmed. */
export function normalizeDoneCondition(text: string): string {
  return text.trim().toLowerCase();
}

/**
 * Removes the jobs whose done condition a previous round already tried, so a
 * resumed night does not redo them. Both sides are compared after
 * normalizeDoneCondition, so the set may carry raw or normalized conditions.
 * The input array is not modified.
 */
export function dropAlreadyTried(jobs: readonly Job[], triedDoneConditions: ReadonlySet<string>): Job[] {
  const tried = new Set<string>();
  for (const condition of triedDoneConditions) {
    tried.add(normalizeDoneCondition(condition));
  }
  return jobs.filter((job) => !tried.has(normalizeDoneCondition(job.doneCondition)));
}

/**
 * Continues the J-numbering past the highest existing id: from J09 comes
 * J10, from J14 comes J15, J16. Ids are zero-padded to two digits like the
 * planner's, and an id already used is never handed out again. Ids that are
 * not J-numbers are ignored.
 */
export function nextJobIds(existingIds: readonly string[], count: number): string[] {
  let highest = 0;
  for (const id of existingIds) {
    const match = /^J(\d+)$/.exec(id.trim());
    if (match !== null) {
      highest = Math.max(highest, Number(match[1]));
    }
  }
  const ids: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    ids.push(`J${String(highest + index).padStart(2, "0")}`);
  }
  return ids;
}

/**
 * The branch name the planner gives a job with this id: "lazarus/job-<id>".
 * The planner builds the name from the id, so a renumbered job takes the
 * same branch its new id would have been planned under.
 */
export function jobBranch(id: string): string {
  return `lazarus/job-${id}`;
}

/** What a round's jobs ended up as, counted for the round's finished event. */
export interface RoundOutcome {
  merged: number;
  needsHuman: number;
  noSafeFix: number;
}

/**
 * Every dependency runFixRounds needs: budgets, planning, persistence and
 * the per-job work itself. Injected so the loop can be tested with fakes and
 * the night loop can wire it to the real checkpoint store, logger and surgeon.
 */
export interface FixRoundsDeps {
  /** True while the night still has room (time and attempts) for another job. */
  hasRoomForTry(): boolean;
  /** True while the night is under its job cap. */
  underJobCap(): boolean;
  /** Re-assesses the patient; only called when a round has no saved plan. */
  triage(): Promise<PatientVitals>;
  /** Plans jobs from fresh vitals. */
  plan(vitals: PatientVitals): Promise<{ jobs: Job[] }>;
  /** Done conditions an earlier round already satisfied, normalized or raw. */
  triedDoneConditions(): Set<string>;
  /** Every job id the night has used so far, so new ids never reuse one. */
  existingIds(): string[];
  /** The jobs saved for a round, or undefined when the round has no saved plan. */
  loadRound(round: number): Promise<Job[] | undefined>;
  /** Saves a round's jobs under the "rounds" checkpoint (step "round-<n>"). */
  saveRound(round: number, jobs: Job[]): Promise<void>;
  /** Runs one job through the surgeon, verifier, gate and merge. */
  runJob(job: Job): Promise<void>;
  /** The second pass over a finished round's jobs. */
  secondPass(jobs: Job[]): Promise<void>;
  /** Counts what a round's jobs ended up as. */
  outcome(jobs: Job[]): RoundOutcome;
  /** Logs one event of the night; the night loop maps these to its logger. */
  log(event: string, detail?: unknown): Promise<void>;
  /** The round number to start at (the first unfinished round of a resumed night). */
  startRound: number;
}

export interface FixRoundsResult {
  /** How many rounds ran jobs. */
  rounds: number;
}

/** Escapes regex metacharacters so an id matches as plain text. */
function escapeIdForPattern(id: string): string {
  return id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A global pattern matching any of the given ids as a whole token, longest
 * id first so a longer id is never cut short by a shorter one.
 */
function idTokenPattern(ids: readonly string[]): RegExp {
  const longestFirst = [...ids].sort((a, b) => b.length - a.length);
  return new RegExp(`\\b(${longestFirst.map(escapeIdForPattern).join("|")})\\b`, "g");
}

/**
 * Replaces every whole-token reference to a renamed id inside a value:
 * strings map through the rename table, arrays and plain objects are walked
 * as they are, everything else passes through unchanged. The pass reads the
 * original values, so a rename never chains into another rename.
 */
function renameReferences(value: unknown, renamed: ReadonlyMap<string, string>, pattern: RegExp): unknown {
  if (typeof value === "string") {
    return value.replace(pattern, (token) => renamed.get(token) ?? token);
  }
  if (Array.isArray(value)) {
    return value.map((item) => renameReferences(item, renamed, pattern));
  }
  if (value !== null && typeof value === "object") {
    const walked: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      walked[key] = renameReferences(item, renamed, pattern);
    }
    return walked;
  }
  return value;
}

/**
 * Gives each job the id at its position: its branch becomes the planner's
 * branch name for that id, and every reference to the planner's original id
 * (a dependsOn entry, the prompt text, any other field) is renamed to the
 * new id in the same pass. Nothing a renumbered job carries may still name
 * the id it was planned under.
 */
function assignJobIds(jobs: readonly Job[], ids: readonly string[]): Job[] {
  const renamed = new Map<string, string>();
  jobs.forEach((job, index) => {
    if (job.id !== ids[index]) {
      renamed.set(job.id, ids[index]);
    }
  });
  const pattern = renamed.size === 0 ? undefined : idTokenPattern([...renamed.keys()]);
  return jobs.map((job, index) => {
    const renumbered = pattern === undefined ? job : (renameReferences(job, renamed, pattern) as Job);
    return { ...renumbered, id: ids[index], branch: jobBranch(ids[index]) };
  });
}

/**
 * Runs fix rounds until the night says stop: no room for another try, over
 * the job cap, or a round left with no jobs. Each round either reuses its
 * saved jobs or triages, plans, drops the already-tried done conditions and
 * renumbers; then every job runs (stopping when the budgets bite mid-round),
 * the second pass takes over the round's jobs, and the round is logged as
 * finished. Returns the number of rounds that ran jobs.
 */
export async function runFixRounds(deps: FixRoundsDeps): Promise<FixRoundsResult> {
  let rounds = 0;
  for (let round = deps.startRound; ; round += 1) {
    if (!deps.hasRoomForTry() || !deps.underJobCap()) {
      break;
    }
    let jobs = await deps.loadRound(round);
    if (jobs === undefined) {
      const vitals = await deps.triage();
      const planned = await deps.plan(vitals);
      const fresh = dropAlreadyTried(planned.jobs, deps.triedDoneConditions());
      jobs = assignJobIds(fresh, nextJobIds(deps.existingIds(), fresh.length));
      await deps.saveRound(round, jobs);
    }
    if (jobs.length === 0) {
      await deps.log("night.round.none", { round });
      break;
    }
    await deps.log("night.round.started", { round, jobs: jobs.map((job) => job.id) });
    let ranAny = false;
    let interrupted = false;
    for (const job of jobs) {
      if (!deps.hasRoomForTry() || !deps.underJobCap()) {
        interrupted = true;
        break;
      }
      await deps.runJob(job);
      ranAny = true;
    }
    if (ranAny) {
      rounds += 1;
    }
    if (interrupted) {
      break;
    }
    await deps.secondPass(jobs);
    await deps.log("night.round.finished", { round, ...deps.outcome(jobs) });
  }
  return { rounds };
}

/** One watch check: what the crew measures when it looks at the patient. */
export interface WatchCheck {
  auditTotal: number;
  sonarIssues: number;
  upstreamHead: string;
}

/**
 * Every dependency runWatch needs: the room check, the wait, the measurement,
 * the fix round, the log and the time left. Injected so the loop can be tested
 * with fakes and the night loop can wire it to the real checks.
 */
export interface WatchDeps {
  /** True while the night still has room for another watch. */
  hasRoomForWatch(): boolean;
  /** Minutes to wait between two checks. */
  waitMinutes: number;
  /** Sleeps for the given milliseconds. */
  sleep(ms: number): Promise<void>;
  /** Measures the patient once. */
  check(): Promise<WatchCheck>;
  /** Runs one fix round over the work a change revealed. */
  fixRound(): Promise<{ newJobs: number }>;
  /** Logs one event of the night; the night loop maps these to its logger. */
  log(event: string, detail?: unknown): Promise<void>;
  /** Minutes of night budget left, logged with every watch. */
  minutesLeft(): number;
}

export interface WatchResult {
  /** How many watches ran. */
  watches: number;
  /** How many watches found new work and ran a fix round. */
  changes: number;
}

/** The default wait between two watches, in minutes. */
export const DEFAULT_WATCH_MINUTES = 20;

/** The watch wait: LAZARUS_WATCH_MINUTES must be a positive integer; unset means the default. */
export function readWatchMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LAZARUS_WATCH_MINUTES?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_WATCH_MINUTES;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw new Error("LAZARUS_WATCH_MINUTES must be a positive integer");
  }
  return value;
}

/** True when a check can mean new work: a count went up or the head moved. */
function revealsNewWork(before: WatchCheck, after: WatchCheck): boolean {
  return (
    after.auditTotal > before.auditTotal ||
    after.sonarIssues > before.sonarIssues ||
    after.upstreamHead !== before.upstreamHead
  );
}

/** The reason of a failed check, for the night.watch.failed detail. */
function watchFailureReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Takes the first check as the baseline. A failed first check is logged as
 * watch 0, waited out and retried while the night still has room, so one short
 * error at that moment cannot end a night that has hours left. Returns
 * undefined when the checks keep failing until there is no room left.
 */
async function takeFirstBaseline(deps: WatchDeps): Promise<WatchCheck | undefined> {
  for (;;) {
    try {
      return await deps.check();
    } catch (error) {
      await deps.log("night.watch.failed", { watch: 0, reason: watchFailureReason(error) });
      if (!deps.hasRoomForWatch()) {
        return undefined;
      }
      await deps.sleep(deps.waitMinutes * 60 * 1000);
    }
  }
}

/**
 * Keeps watch after a fix round planned no new jobs: takes a first check as the
 * baseline, retrying a failed first check after the wait while the night has
 * room, then loops while the night has room, logging each check and sleeping
 * the wait before the next one. A check that can mean new work (a count up or
 * the head moved) logs night.watch.change and runs a fix round, then takes a
 * fresh check as the new baseline. A check that throws logs night.watch.failed
 * and goes on with the last good baseline; night.watch is never logged for a
 * check that was not taken. Returns the watch and change counts.
 */
export async function runWatch(deps: WatchDeps): Promise<WatchResult> {
  const firstBaseline = await takeFirstBaseline(deps);
  if (firstBaseline === undefined) {
    return { watches: 0, changes: 0 };
  }
  let baseline: WatchCheck = firstBaseline;
  let watches = 0;
  let changes = 0;
  while (deps.hasRoomForWatch()) {
    watches += 1;
    await deps.log("night.watch", {
      watch: watches,
      minutesLeft: deps.minutesLeft(),
      auditTotal: baseline.auditTotal,
      sonarIssues: baseline.sonarIssues,
      upstreamHead: baseline.upstreamHead,
    });
    await deps.sleep(deps.waitMinutes * 60 * 1000);
    let next: WatchCheck;
    try {
      next = await deps.check();
    } catch (error) {
      await deps.log("night.watch.failed", { watch: watches, reason: watchFailureReason(error) });
      continue;
    }
    if (!revealsNewWork(baseline, next)) {
      baseline = next;
      continue;
    }
    changes += 1;
    await deps.log("night.watch.change", { watch: watches, before: baseline, after: next });
    await deps.fixRound();
    try {
      baseline = await deps.check();
    } catch (error) {
      // The fresh baseline never arrived: go on with the last good one.
      await deps.log("night.watch.failed", { watch: watches, reason: watchFailureReason(error) });
    }
  }
  return { watches, changes };
}