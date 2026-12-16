import {
  FileWorkflowRunStore,
  type AgentWorkflow,
  type AgentWorkflowRunOutput,
} from "@future-agi/omega-core";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-checkpoints-"));
  // Omega's file stores keep their at-rest key in $OMEGA_HOME/store.key; give
  // each test its own home so the suite never touches (or needs) ~/.omega.
  previousOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega-home");
});

afterEach(async () => {
  if (previousOmegaHome === undefined) {
    delete process.env.OMEGA_HOME;
  } else {
    process.env.OMEGA_HOME = previousOmegaHome;
  }
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const statePath = () => path.join(tmpDir, "state", "night.json");

const options = () => ({
  statePath: statePath(),
  runId: "night-2026-12-19",
  now: () => new Date("2026-12-19T21:04:11.532Z"),
});

/** Write an Omega run into the same store file directly, without the adapter. */
async function seedRun(run: AgentWorkflowRunOutput): Promise<void> {
  const store = new FileWorkflowRunStore(statePath());
  await store.save({
    workflow: { id: run.workflowId, name: run.workflowId, nodes: [], edges: [] },
    input: { input: {} },
    run,
  });
}

describe("CheckpointStore (adapter over Omega's FileWorkflowRunStore)", () => {
  it("starts empty and reports when the store file has no night run yet", async () => {
    const issues: string[] = [];
    const store = await CheckpointStore.open({ ...options(), onRecoveryIssue: (m) => issues.push(m) });

    expect(store.isDone("J07", "build")).toBe(false);
    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/no checkpoint run/);
    expect(store.loadIssue).toMatch(/no checkpoint run/);
  });

  it("persists steps into the store file and a fresh instance resumes from them", async () => {
    const store = await CheckpointStore.open(options());
    await store.markStep("J07", "replace-tough-cookie", "running");
    await store.markStep("J07", "replace-tough-cookie", "done", "abc1234");

    // Omega writes the store file encrypted at rest; read it through its store.
    const raw = new FileWorkflowRunStore(statePath());
    const stored = await raw.get("night-2026-12-19");
    expect(stored).toMatchObject({ id: "night-2026-12-19", workflowId: "lazarus-night" });

    const reloaded = await CheckpointStore.open(options());
    expect(reloaded.loadIssue).toBeUndefined();
    expect(reloaded.isDone("J07", "replace-tough-cookie")).toBe(true);
    expect(reloaded.lastUnfinished()).toBeUndefined();
  });

  it("keeps one record per (job, step): marking again replaces, never duplicates", async () => {
    const store = await CheckpointStore.open(options());
    await store.markStep("J07", "build", "running");
    await store.markStep("J07", "build", "done");

    const reloaded = await CheckpointStore.open(options());
    const records = await reloaded.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ jobId: "J07", step: "build", status: "done" });
  });

  it("keeps records for different jobs and steps separate", async () => {
    const store = await CheckpointStore.open(options());
    await store.markStep("J07", "build", "done");
    await store.markStep("J08", "build", "running");

    const reloaded = await CheckpointStore.open(options());
    expect(reloaded.isDone("J07", "build")).toBe(true);
    expect(reloaded.isDone("J08", "build")).toBe(false);
  });

  it("points lastUnfinished at the most recent step that is not done", async () => {
    const store = await CheckpointStore.open(options());
    await store.markStep("J07", "build", "done");
    await store.markStep("J07", "tests", "running");
    await store.markStep("J07", "lint", "failed");

    expect(store.lastUnfinished()).toMatchObject({ jobId: "J07", step: "lint", status: "failed" });
  });

  it("carries the step's detail through the store so a resume can reuse it", async () => {
    const store = await CheckpointStore.open(options());
    const detail = { command: "npm run build", exitCode: 0, ok: true };
    await store.markStep("triage", "build", "done", undefined, detail);

    const reloaded = await CheckpointStore.open(options());
    const records = await reloaded.load();
    expect(records[0].detail).toEqual(detail);
  });

  it("uses the injected clock for timestamps", async () => {
    const store = await CheckpointStore.open(options());
    const record = await store.markStep("J07", "build", "done");
    expect(record.timestamp).toBe("2026-12-19T21:04:11.532Z");
  });

  it("starts empty and reports when the store file is corrupt", async () => {
    await fs.mkdir(path.dirname(statePath()), { recursive: true });
    await fs.writeFile(statePath(), "{not json", "utf8");
    const issues: string[] = [];
    const store = await CheckpointStore.open({ ...options(), onRecoveryIssue: (m) => issues.push(m) });

    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues[0]).toMatch(/could not read checkpoint run/);
  });

  it("starts empty and reports when the store file cannot be read at all", async () => {
    // a directory at the store path makes reading fail with EISDIR, not ENOENT
    await fs.mkdir(statePath(), { recursive: true });
    const issues: string[] = [];
    const store = await CheckpointStore.open({ ...options(), onRecoveryIssue: (m) => issues.push(m) });

    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues[0]).toMatch(/could not read checkpoint run/);
  });

  it("leaves runs from other tools in the store file alone (Omega merges saves)", async () => {
    await seedRun({
      id: "other-run",
      workflowId: "other",
      traceId: "other-run",
      status: "succeeded",
      startedAt: "2026-12-19T20:00:00.000Z",
      endedAt: "2026-12-19T20:00:00.000Z",
      supersteps: 0,
      output: {},
      steps: [],
      checkpoints: [],
    });
    const store = await CheckpointStore.open(options());
    await store.markStep("J07", "build", "done");

    const raw = new FileWorkflowRunStore(statePath());
    expect(await raw.get("other-run")).toBeDefined();
    expect(await raw.get("night-2026-12-19")).toBeDefined();
  });

  it("decodes records from steps without a checkpoint-record output and skips junk steps", async () => {
    await seedRun({
      id: "night-2026-12-19",
      workflowId: "lazarus-night",
      traceId: "night-2026-12-19",
      status: "waiting",
      startedAt: "2026-12-19T20:01:00.000Z",
      endedAt: "2026-12-19T20:01:05.000Z",
      supersteps: 0,
      output: {},
      steps: [
      {
        nodeId: "J09:tests",
        kind: "tool",
        status: "succeeded",
        superstep: 0,
        startedAt: "2026-12-19T20:01:00.000Z",
        endedAt: "2026-12-19T20:01:05.000Z",
        input: {},
      },
      {
        nodeId: "not-a-lazarus-step",
        kind: "tool",
        status: "succeeded",
        superstep: 0,
        startedAt: "2026-12-19T20:01:00.000Z",
        endedAt: "2026-12-19T20:01:00.000Z",
        input: {},
      },
      ],
      checkpoints: [],
    });
    const store = await CheckpointStore.open(options());

    const records = await store.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      jobId: "J09",
      step: "tests",
      status: "done",
      timestamp: "2026-12-19T20:01:05.000Z",
    });
  });

  it("defaults the state path and derives one run per night from the clock", () => {
    const store = new CheckpointStore({ now: () => new Date("2026-12-19T21:04:11.532Z") });
    expect(store.statePath).toBe(path.join("runs", "state", "night.json"));
    expect(store.runId).toBe("night-2026-12-19");
  });
});
