import {
  FileWorkflowRunStore,
  type AgentWorkflow,
  type AgentWorkflowRunInput,
  type AgentWorkflowRunOutput,
  type AgentWorkflowStepResult,
  type JsonObject,
} from "@future-agi/omega-core";
import path from "node:path";

/** Lifecycle of one step inside one job. */
export type StepStatus = "pending" | "running" | "done" | "failed";

/**
 * One record per (job, step): how far the night crew has got. Stored as the
 * output of one step of Omega's durable run for the night, so the whole
 * checkpoint state lives in Omega's own file-backed workflow run store.
 */
export interface CheckpointRecord {
  jobId: string;
  step: string;
  status: StepStatus;
  commitSha?: string;
  timestamp: string;
  /**
   * The step's payload (for example a Triage step's result), so a resume can
   * reuse finished work without redoing it. Must be JSON-serializable: it is
   * written to disk inside Omega's run record.
   */
  detail?: unknown;
}

export interface CheckpointStoreOptions {
  /** Where the Omega run store file lives. Defaults to runs/state/night.json. */
  statePath?: string;
  /** One durable run per night. Defaults to night-<UTC date of the clock>. */
  runId?: string;
  /** Clock, injectable for tests. */
  now?: () => Date;
  /** Where recovery notices go. Defaults to console.warn. */
  onRecoveryIssue?: (message: string) => void;
}

const DEFAULT_STATE_PATH = path.join("runs", "state", "night.json");
const NIGHT_WORKFLOW_ID = "lazarus-night";

/** Omega step statuses for each Lazarus step status. */
const STATUS_TO_OMEGA: Record<StepStatus, AgentWorkflowStepResult["status"]> = {
  pending: "skipped",
  running: "waiting",
  done: "succeeded",
  failed: "failed",
};

const OMEGA_TO_STATUS: Record<AgentWorkflowStepResult["status"], StepStatus> = {
  succeeded: "done",
  failed: "failed",
  waiting: "running",
  skipped: "pending",
};

/**
 * The workflow definition every night run carries. Lazarus does not execute
 * this graph; it only uses Omega's durable run store to hold the night's
 * records, so a minimal valid workflow is enough.
 */
const NIGHT_WORKFLOW: AgentWorkflow = {
  id: NIGHT_WORKFLOW_ID,
  name: "Lazarus night",
  description: "Durable night state: one record per job step.",
  nodes: [],
  edges: [],
};

/**
 * Crash-safe store for night state: one durable Omega run per night, one
 * record per (job, step). Omega's FileWorkflowRunStore provides the
 * cross-process file lock, the merge into a fresh read and the
 * missing-file-as-empty behavior; this class is a thin adapter over it.
 */
export class CheckpointStore {
  readonly statePath: string;
  readonly runId: string;
  /** Set when the last load had to start from empty state; undefined otherwise. */
  loadIssue: string | undefined;

  private records: CheckpointRecord[] = [];
  private readonly store: FileWorkflowRunStore;
  private readonly now: () => Date;
  private readonly onRecoveryIssue: (message: string) => void;

  constructor(options: CheckpointStoreOptions = {}) {
    this.statePath = options.statePath ?? DEFAULT_STATE_PATH;
    this.now = options.now ?? (() => new Date());
    this.runId = options.runId ?? `night-${this.now().toISOString().slice(0, 10)}`;
    this.onRecoveryIssue =
      options.onRecoveryIssue ?? ((message) => console.warn(`[lazarus] ${message}`));
    this.store = new FileWorkflowRunStore(this.statePath);
  }

  /** Open a store and load its night run, ready to resume. */
  static async open(options: CheckpointStoreOptions = {}): Promise<CheckpointStore> {
    const store = new CheckpointStore(options);
    await store.load();
    return store;
  }

  /**
   * (Re)load the night's run from the store. A missing run (first night) or an
   * unreadable file must not crash the night: the store starts empty and
   * reports the problem instead. Returns the loaded records, oldest first.
   */
  async load(): Promise<CheckpointRecord[]> {
    this.loadIssue = undefined;
    this.records = [];
    let run: AgentWorkflowRunOutput | undefined;
    try {
      const record = await this.store.get(this.runId);
      run = record?.run;
    } catch (err) {
      this.recover(
        `could not read checkpoint run ${this.runId} from ${this.statePath} (${describe(err)}); starting with empty state`,
      );
      return [];
    }
    if (run === undefined) {
      this.recover(`no checkpoint run ${this.runId} in ${this.statePath}; starting with empty state`);
      return [];
    }
    for (const stepResult of run.steps) {
      const record = isRecord(stepResult.output) ? stepResult.output : decodeStepResult(stepResult);
      if (record !== undefined) {
        this.records.push(record);
      }
    }
    return this.records;
  }

  /**
   * Persist the night's records through Omega's store. Saves take a
   * cross-process file lock and merge into a fresh read, so a parallel writer
   * (for example another Lazarus process on the same state file) is never lost.
   */
  async save(): Promise<void> {
    const input: AgentWorkflowRunInput = { input: { runId: this.runId } };
    await this.store.save({ workflow: NIGHT_WORKFLOW, input, run: this.toRunOutput() });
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
    detail?: unknown,
  ): Promise<CheckpointRecord> {
    const record: CheckpointRecord = {
      jobId,
      step,
      status,
      ...(commitSha !== undefined ? { commitSha } : {}),
      ...(detail !== undefined ? { detail } : {}),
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

  /** The durable Omega run that carries the night's records, one step per record. */
  private toRunOutput(): AgentWorkflowRunOutput {
    const timestamps = this.records.map((r) => r.timestamp);
    const now = this.now().toISOString();
    const startedAt = timestamps.length > 0 ? timestamps.reduce((a, b) => earlier(a, b), timestamps[0]) : now;
    const endedAt = timestamps.length > 0 ? timestamps.reduce((a, b) => later(a, b), timestamps[0]) : now;
    return {
      id: this.runId,
      workflowId: NIGHT_WORKFLOW_ID,
      traceId: this.runId,
      status: this.records.every((r) => r.status === "done") ? "succeeded" : "waiting",
      startedAt,
      endedAt,
      supersteps: 0,
      output: { recordCount: this.records.length },
      steps: this.records.map(toStepResult),
      checkpoints: [],
    };
  }
}

/** Node id that encodes one (job, step) record inside the night run. */
function stepNodeId(jobId: string, step: string): string {
  return `${jobId}:${step}`;
}

function toStepResult(record: CheckpointRecord): AgentWorkflowStepResult {
  return {
    nodeId: stepNodeId(record.jobId, record.step),
    kind: "tool",
    status: STATUS_TO_OMEGA[record.status],
    superstep: 0,
    startedAt: record.timestamp,
    endedAt: record.timestamp,
    input: { jobId: record.jobId, step: record.step },
    output: record as unknown as JsonObject,
  };
}

/**
 * Fallback for a stored step without a checkpoint-record output (for example
 * one written by other tooling): decode the record from the node id and status.
 */
function decodeStepResult(stepResult: AgentWorkflowStepResult): CheckpointRecord | undefined {
  const separator = stepResult.nodeId.indexOf(":");
  if (separator <= 0) {
    return undefined;
  }
  const jobId = stepResult.nodeId.slice(0, separator);
  const step = stepResult.nodeId.slice(separator + 1);
  const status = OMEGA_TO_STATUS[stepResult.status];
  if (status === undefined) {
    return undefined;
  }
  return {
    jobId,
    step,
    status,
    timestamp: stepResult.endedAt,
  };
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

function earlier(a: string, b: string): string {
  return a < b ? a : b;
}

function later(a: string, b: string): string {
  return a > b ? a : b;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
