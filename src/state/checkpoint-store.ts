import { promises as fs } from "node:fs";
import path from "node:path";

/** Lifecycle of one step inside one job. */
export type StepStatus = "pending" | "running" | "done" | "failed";

/** One record per (job, step): how far the night crew has got. */
export interface CheckpointRecord {
  jobId: string;
  step: string;
  status: StepStatus;
  commitSha?: string;
  timestamp: string;
}

export interface CheckpointStoreOptions {
  /** Where the state file lives. Defaults to runs/state/night.json. */
  statePath?: string;
  /** Clock, injectable for tests. */
  now?: () => Date;
  /** Where recovery notices go. Defaults to console.warn. */
  onRecoveryIssue?: (message: string) => void;
}

interface CheckpointFile {
  version: 1;
  steps: CheckpointRecord[];
}

const DEFAULT_STATE_PATH = path.join("runs", "state", "night.json");

/**
 * Crash-safe store for night state: one record per step, written to disk
 * after every change so a kill at any point can resume where it stopped.
 */
export class CheckpointStore {
  readonly statePath: string;
  /** Set when the last load had to start from empty state; undefined otherwise. */
  loadIssue: string | undefined;

  private records: CheckpointRecord[] = [];
  private readonly now: () => Date;
  private readonly onRecoveryIssue: (message: string) => void;

  constructor(options: CheckpointStoreOptions = {}) {
    this.statePath = options.statePath ?? DEFAULT_STATE_PATH;
    this.now = options.now ?? (() => new Date());
    this.onRecoveryIssue =
      options.onRecoveryIssue ?? ((message) => console.warn(`[lazarus] ${message}`));
  }

  /** Open a store and load its state file, ready to resume. */
  static async open(options: CheckpointStoreOptions = {}): Promise<CheckpointStore> {
    const store = new CheckpointStore(options);
    await store.load();
    return store;
  }

  /**
   * (Re)load the state file. A missing or corrupt file must not crash the
   * night: the store starts empty and reports the problem instead.
   */
  async load(): Promise<void> {
    this.loadIssue = undefined;
    this.records = [];
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.recover(`no checkpoint file at ${this.statePath}; starting with empty state`);
      } else {
        this.recover(
          `could not read checkpoint file at ${this.statePath} (${describe(err)}); starting with empty state`,
        );
      }
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      this.recover(
        `checkpoint file at ${this.statePath} is corrupt (${describe(err)}); starting with empty state`,
      );
      return;
    }
    const steps = (parsed as CheckpointFile | null)?.steps;
    if (!Array.isArray(steps)) {
      this.recover(
        `checkpoint file at ${this.statePath} has an unexpected shape; starting with empty state`,
      );
      return;
    }
    this.records = steps.filter(isRecord);
  }

  /**
   * Persist all records with write-then-rename, so a kill mid-write can never
   * leave a torn night.json behind.
   */
  async save(): Promise<void> {
    const file: CheckpointFile = { version: 1, steps: this.records };
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    const tmpPath = `${this.statePath}.tmp`;
    await fs.writeFile(tmpPath, `${JSON.stringify(file, null, 2)}\n`, "utf8");
    await fs.rename(tmpPath, this.statePath);
  }

  /**
   * Upsert the record for one (job, step) and save it. One record per step:
   * marking a step again replaces its earlier record.
   */
  async markStep(
    jobId: string,
    step: string,
    status: StepStatus,
    commitSha?: string,
  ): Promise<CheckpointRecord> {
    const record: CheckpointRecord = {
      jobId,
      step,
      status,
      ...(commitSha !== undefined ? { commitSha } : {}),
      timestamp: this.now().toISOString(),
    };
    const existing = this.records.findIndex((r) => r.jobId === jobId && r.step === step);
    if (existing >= 0) {
      this.records[existing] = record;
    } else {
      this.records.push(record);
    }
    await this.save();
    return record;
  }

  isDone(jobId: string, step: string): boolean {
    return this.find(jobId, step)?.status === "done";
  }

  /** The most recent record that is not done, or undefined when everything finished. */
  lastUnfinished(): CheckpointRecord | undefined {
    for (let i = this.records.length - 1; i >= 0; i--) {
      const record = this.records[i];
      if (record.status !== "done") {
        return record;
      }
    }
    return undefined;
  }

  private find(jobId: string, step: string): CheckpointRecord | undefined {
    return this.records.find((r) => r.jobId === jobId && r.step === step);
  }

  private recover(message: string): void {
    this.loadIssue = message;
    this.onRecoveryIssue(message);
  }
}

function isRecord(value: unknown): value is CheckpointRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const r = value as Record<string, unknown>;
  return (
    typeof r.jobId === "string" &&
    typeof r.step === "string" &&
    (r.status === "pending" || r.status === "running" || r.status === "done" || r.status === "failed") &&
    typeof r.timestamp === "string" &&
    (r.commitSha === undefined || typeof r.commitSha === "string")
  );
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
