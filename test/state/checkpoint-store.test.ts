import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-checkpoints-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const statePath = () => path.join(tmpDir, "state", "night.json");

describe("CheckpointStore", () => {
  it("starts empty and reports when the state file is missing", async () => {
    const issues: string[] = [];
    const store = await CheckpointStore.open({
      statePath: statePath(),
      onRecoveryIssue: (message) => issues.push(message),
    });

    expect(store.isDone("J07", "build")).toBe(false);
    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatch(/no checkpoint file/);
    expect(store.loadIssue).toMatch(/no checkpoint file/);
  });

  it("starts empty and reports when the state file is corrupt", async () => {
    await fs.mkdir(path.dirname(statePath()), { recursive: true });
    await fs.writeFile(statePath(), "{not json", "utf8");
    const issues: string[] = [];
    const store = await CheckpointStore.open({
      statePath: statePath(),
      onRecoveryIssue: (message) => issues.push(message),
    });

    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues[0]).toMatch(/corrupt/);
  });

  it("starts empty when the state file has an unexpected shape", async () => {
    await fs.mkdir(path.dirname(statePath()), { recursive: true });
    await fs.writeFile(statePath(), JSON.stringify({ hello: 1 }), "utf8");
    const issues: string[] = [];
    const store = await CheckpointStore.open({
      statePath: statePath(),
      onRecoveryIssue: (message) => issues.push(message),
    });

    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues[0]).toMatch(/unexpected shape/);
  });

  it("skips malformed records instead of crashing on reload", async () => {
    await fs.mkdir(path.dirname(statePath()), { recursive: true });
    await fs.writeFile(
      statePath(),
      JSON.stringify({
        version: 1,
        steps: [
          { jobId: "J07", step: "build", status: "done", timestamp: "2026-12-19T21:04:11.532Z" },
          { nope: true },
          null,
        ],
      }),
      "utf8",
    );
    const store = await CheckpointStore.open({ statePath: statePath() });

    expect(store.isDone("J07", "build")).toBe(true);
    expect(store.lastUnfinished()).toBeUndefined();
  });

  it("starts empty when the state file cannot be read at all", async () => {
    // a directory at the state path makes readFile fail with EISDIR, not ENOENT
    await fs.mkdir(statePath(), { recursive: true });
    const issues: string[] = [];
    const store = await CheckpointStore.open({
      statePath: statePath(),
      onRecoveryIssue: (message) => issues.push(message),
    });

    expect(store.lastUnfinished()).toBeUndefined();
    expect(issues[0]).toMatch(/could not read checkpoint file/);
  });

  it("persists a step with write-then-rename and reloads it", async () => {
    const store = await CheckpointStore.open({ statePath: statePath() });
    await store.markStep("J07", "replace-tough-cookie", "running");
    await store.markStep("J07", "replace-tough-cookie", "done", "abc1234");

    const raw = JSON.parse(await fs.readFile(statePath(), "utf8")) as {
      steps: Array<Record<string, unknown>>;
    };
    expect(raw.steps).toHaveLength(1); // one record per step, not one per mark
    expect(raw.steps[0]).toMatchObject({
      jobId: "J07",
      step: "replace-tough-cookie",
      status: "done",
      commitSha: "abc1234",
    });
    // write-then-rename leaves no temporary file behind
    expect(await fs.readdir(path.dirname(statePath()))).toEqual(["night.json"]);

    const reloaded = await CheckpointStore.open({ statePath: statePath() });
    expect(reloaded.isDone("J07", "replace-tough-cookie")).toBe(true);
    expect(reloaded.lastUnfinished()).toBeUndefined();
  });

  it("keeps records for different jobs and steps separate", async () => {
    const store = await CheckpointStore.open({ statePath: statePath() });
    await store.markStep("J07", "build", "done");
    await store.markStep("J08", "build", "running");

    expect(store.isDone("J07", "build")).toBe(true);
    expect(store.isDone("J08", "build")).toBe(false);
  });

  it("points lastUnfinished at the most recent step that is not done", async () => {
    const store = await CheckpointStore.open({ statePath: statePath() });
    await store.markStep("J07", "build", "done");
    await store.markStep("J07", "tests", "running");
    await store.markStep("J07", "lint", "failed");

    expect(store.lastUnfinished()).toMatchObject({ jobId: "J07", step: "lint", status: "failed" });
  });

  it("uses the injected clock for timestamps", async () => {
    const store = await CheckpointStore.open({
      statePath: statePath(),
      now: () => new Date("2026-12-19T21:04:11.532Z"),
    });
    const record = await store.markStep("J07", "build", "done");
    expect(record.timestamp).toBe("2026-12-19T21:04:11.532Z");
  });

  it("defaults the state path to runs/state/night.json", () => {
    const store = new CheckpointStore();
    expect(store.statePath).toBe(path.join("runs", "state", "night.json"));
  });
});
