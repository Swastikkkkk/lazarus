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
}

/** UTC stamp for file names, like 2026-12-19T21-04-11Z. */
export function formatRunStamp(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace(/:/g, "-")}Z`;
}

/**
 * One run, two files: runs/<run-start>.jsonl for machines and a readable
 * runs/<run-start>.log alongside it. The run start is fixed once, when the
 * logger is created, so a night's events stay in one pair of files.
 */
export class JsonlLogger {
  readonly runsDir: string;
  readonly runStamp: string;
  readonly jsonlPath: string;
  readonly logPath: string;

  private readonly now: () => Date;
  private queue: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<(event: LogEvent) => unknown>();
  private readonly listenerPromises = new Set<Promise<void>>();

  constructor(options: JsonlLoggerOptions = {}) {
    this.runsDir = options.runsDir ?? "runs";
    this.now = options.now ?? (() => new Date());
    this.runStamp = formatRunStamp(this.now());
    this.jsonlPath = path.join(this.runsDir, `${this.runStamp}.jsonl`);
    this.logPath = path.join(this.runsDir, `${this.runStamp}.log`);
  }

  /** Append one event to both files, creating the runs directory if missing. */
  log(event: LogEvent): Promise<void> {
    const ts = this.now().toISOString();
    const task = async () => {
      await fs.mkdir(this.runsDir, { recursive: true });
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
