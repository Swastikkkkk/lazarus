import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatRunStamp, JsonlLogger } from "../../src/log/jsonl-logger.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-logs-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const fixedClock = () => new Date("2026-12-19T21:04:11.532Z");

describe("JsonlLogger", () => {
  it("fixes the run stamp once and derives both file names from it", () => {
    const logger = new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: fixedClock });
    expect(logger.runStamp).toBe("2026-12-19T21-04-11Z");
    expect(logger.jsonlPath).toBe(path.join(tmpDir, "runs", "2026-12-19T21-04-11Z.jsonl"));
    expect(logger.logPath).toBe(path.join(tmpDir, "runs", "2026-12-19T21-04-11Z.log"));
  });

  it("creates the runs directory and writes one json line per event", async () => {
    const runsDir = path.join(tmpDir, "missing", "runs");
    const logger = new JsonlLogger({ runsDir, now: fixedClock });
    await logger.log({
      agent: "surgeon",
      event: "job.started",
      job: "J07",
      detail: { title: "Replace tough-cookie 2.x" },
    });
    await logger.flush();

    const lines = (await fs.readFile(logger.jsonlPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toEqual({
      ts: "2026-12-19T21:04:11.532Z",
      agent: "surgeon",
      event: "job.started",
      job: "J07",
      detail: { title: "Replace tough-cookie 2.x" },
    });
  });

  it("keeps a parallel readable log", async () => {
    const logger = new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: fixedClock });
    await logger.log({ agent: "night-nurse", event: "night.started", detail: { patient: "request" } });
    await logger.log({ agent: "verifier", event: "gate.result", job: "J07" });
    await logger.flush();

    const text = await fs.readFile(logger.logPath, "utf8");
    expect(text).toContain(
      '2026-12-19T21:04:11.532Z night-nurse night.started {"patient":"request"}',
    );
    expect(text).toContain("2026-12-19T21:04:11.532Z verifier gate.result [J07]");
  });

  it("omits optional fields when they are not given", async () => {
    const logger = new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: fixedClock });
    await logger.log({ agent: "triage", event: "triage.vitals" });
    await logger.flush();

    const line = JSON.parse(await fs.readFile(logger.jsonlPath, "utf8")) as Record<string, unknown>;
    expect(line).toEqual({ ts: "2026-12-19T21:04:11.532Z", agent: "triage", event: "triage.vitals" });
    expect(Object.keys(line)).toEqual(["ts", "agent", "event"]);
  });

  it("appends later events to the same pair of files", async () => {
    const logger = new JsonlLogger({ runsDir: path.join(tmpDir, "runs") });
    await logger.log({ agent: "verifier", event: "tests.result" });
    await logger.log({ agent: "verifier", event: "gate.result" });
    await logger.flush();

    const lines = (await fs.readFile(logger.jsonlPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(2);
  });

  it("defaults to the runs directory and the real clock", () => {
    const logger = new JsonlLogger();
    expect(logger.runsDir).toBe("runs");
    expect(logger.runStamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/);
  });

  it("calls a listener with each event after it is written", async () => {
    const logger = new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: fixedClock });
    const seen: string[] = [];
    logger.addListener((event) => {
      seen.push(event.event);
    });
    await logger.log({ agent: "night", event: "night.started" });
    await logger.log({ agent: "night", event: "night.finished" });
    expect(seen).toEqual(["night.started", "night.finished"]);
  });

  it("a throwing or rejecting listener never breaks logging, and flushListeners waits", async () => {
    const logger = new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: fixedClock });
    let releaseSlow: () => void = () => {};
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let slowDone = false;
    logger.addListener((event) => {
      if (event.event === "boom") throw new Error("listener exploded");
      if (event.event === "slow") return slow.then(() => { slowDone = true; });
      return Promise.reject(new Error("listener rejected"));
    });
    await logger.log({ agent: "night", event: "boom" });
    await logger.log({ agent: "night", event: "reject" });
    await logger.log({ agent: "night", event: "slow" });
    const pending = logger.flushListeners();
    expect(slowDone).toBe(false);
    releaseSlow();
    await pending;
    expect(slowDone).toBe(true);
    const lines = (await fs.readFile(logger.jsonlPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
  });
});

describe("formatRunStamp", () => {
  it("formats a UTC stamp with colons replaced by dashes", () => {
    expect(formatRunStamp(new Date("2026-12-19T21:04:11.532Z"))).toBe("2026-12-19T21-04-11Z");
  });
});
