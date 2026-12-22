import { promises as fs } from "node:fs";
import path from "node:path";

export interface LogEvent {
  agent: string;
  event: string;
  job?: string;
  detail?: unknown;
}

export interface JsonlLoggerOptions {
  /** Directory the run files live in. Defaults to runs/. */
  runsDir?: string;
  /** Clock, injectable for tests. */
  now?: () => Date;
  /**
   * Continue an existing night's pair of files with this stamp instead of
   * starting a new run. Must match the formatRunStamp shape exactly; anything
   * else throws before a file is touched.
   */
  runStamp?: string;
}

/** UTC stamp for file names, like 2026-12-19T21-04-11Z. */
export function formatRunStamp(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace(/:/g, "-")}Z`;
}

/** Exactly the formatRunStamp shape: four digits, two dashes, a T, colons as dashes, a Z. */
const RUN_STAMP_SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;

/**
 * True when a string is exactly a run stamp: the right shape and a real date.
 * A shaped but impossible stamp (2026-02-30 normalizes to March 2, month 13 is
 * invalid) fails the round trip and is no stamp.
 */
export function isRunStamp(value: string): boolean {
  if (!RUN_STAMP_SHAPE.test(value)) {
    return false;
  }
  const iso = `${value.slice(0, 10)}T${value.slice(11, 19).replace(/-/g, ":")}Z`;
  const date = new Date(iso);
  return !Number.isNaN(date.getTime()) && formatRunStamp(date) === value;
}

/**
 * One run, two files: runs/<run-start>.jsonl for machines and a readable
 * runs/<run-start>.log alongside it. The run start is fixed once, when the
 * logger is created, so a night's events stay in one pair of files. A logger
 * given a runStamp continues that night's pair instead of making a new one.
 */
export class JsonlLogger {
  readonly runsDir: string;
  readonly runStamp: string;
  readonly jsonlPath: string;
  readonly logPath: string;

  private readonly now: () => Date;
  private readonly continued: boolean;
  private tailRepaired = false;
  private queue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(event: LogEvent) => unknown>();
  private readonly listenerPromises = new Set<Promise<void>>();

  constructor(options: JsonlLoggerOptions = {}) {
    this.runsDir = options.runsDir ?? "runs";
    this.now = options.now ?? (() => new Date());
    if (options.runStamp !== undefined) {
      if (!isRunStamp(options.runStamp)) {
        throw new Error(`Invalid run stamp: ${options.runStamp} (expected YYYY-MM-DDTHH-MM-SSZ)`);
      }
      this.continued = true;
      this.runStamp = options.runStamp;
    } else {
      this.continued = false;
      this.runStamp = formatRunStamp(this.now());
    }
    this.jsonlPath = path.join(this.runsDir, `${this.runStamp}.jsonl`);
    this.logPath = path.join(this.runsDir, `${this.runStamp}.log`);
  }

  /** Append one event to both files, creating the runs directory if missing. */
  log(event: LogEvent): Promise<void> {
    const ts = this.now().toISOString();
    const task = async () => {
      await fs.mkdir(this.runsDir, { recursive: true });
      if (this.continued) {
        await this.repairTornTail();
      }
      await Promise.all([
        fs.appendFile(this.jsonlPath, `${JSON.stringify(jsonLine(ts, event))}\n`, "utf8"),
        fs.appendFile(this.logPath, `${readableLine(ts, event)}\n`, "utf8"),
      ]);
      this.notifyListeners(event);
    };
    this.queue = this.queue.then(task, task);
    return this.queue;
  }

  /** Resolves once every queued write has landed on disk. */
  async flush(): Promise<void> {
    await this.queue;
  }

  /**
   * A kill mid-write can leave the last line without its newline; the next
   * event would then glue onto it. Once, before the first append of a
   * continued night, give both files their newline back so every later event
   * starts on its own line. A missing or empty file needs no repair.
   */
  private async repairTornTail(): Promise<void> {
    if (this.tailRepaired) {
      return;
    }
    this.tailRepaired = true;
    for (const filePath of [this.jsonlPath, this.logPath]) {
      try {
        const content = await fs.readFile(filePath);
        if (content.length > 0 && content[content.length - 1] !== 0x0a) {
          await fs.appendFile(filePath, "\n", "utf8");
        }
      } catch {
        // Missing or unreadable: nothing to repair; the append below reports real errors.
      }
    }
  }

  /** Registers a listener called with each event after it is written. */
  addListener(listener: (event: LogEvent) => unknown): void {
    this.listeners.add(listener);
  }

  /** Resolves once every promise a listener returned so far has settled. */
  async flushListeners(): Promise<void> {
    await Promise.all([...this.listenerPromises]);
  }

  /** Calls each listener with the written event; a throw or rejection never breaks logging. */
  private notifyListeners(event: LogEvent): void {
    for (const listener of this.listeners) {
      let returned: unknown;
      try {
        returned = listener(event);
      } catch {
        continue;
      }
      if (returned instanceof Promise) {
        const tracked = returned.then(
          () => undefined,
          () => undefined,
        );
        this.listenerPromises.add(tracked);
        void tracked.then(() => {
          this.listenerPromises.delete(tracked);
        });
      }
    }
  }
}

function jsonLine(ts: string, event: LogEvent): Record<string, unknown> {
  const line: Record<string, unknown> = { ts, agent: event.agent, event: event.event };
  if (event.job !== undefined) {
    line.job = event.job;
  }
  if (event.detail !== undefined) {
    line.detail = event.detail;
  }
  return line;
}

function readableLine(ts: string, event: LogEvent): string {
  const parts = [ts, event.agent, event.event];
  if (event.job !== undefined) {
    parts.push(`[${event.job}]`);
  }
  if (event.detail !== undefined) {
    parts.push(JSON.stringify(event.detail));
  }
  return parts.join(" ");
}
