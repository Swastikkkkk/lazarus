import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { recordLessons, readLessons, type Lesson } from "../../src/memory/lessons.js";

function lesson(over: Partial<Lesson> = {}): Lesson {
  return {
    jobId: "J01",
    kind: "build",
    stage: "verifier",
    reasons: ["npm run build exits 1"],
    nightId: "night-2026-07-14",
    timestamp: "2026-07-14T02:00:00.000Z",
    ...over,
  };
}

describe("lessons", () => {
  const dirs: string[] = [];
  async function stateDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), "lazarus-lessons-"));
    dirs.push(dir);
    return dir;
  }
  afterAll(async () => {
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("lessons survive a new process: write, then read with a fresh ledger in the same directory", async () => {
    const dir = await stateDir();
    await recordLessons([lesson()], { stateDir: dir });
    const read = await readLessons(10, { stateDir: dir });
    expect(read).toEqual([lesson()]);
  });

  it("records one lesson per job and returns the count", async () => {
    const dir = await stateDir();
    const recorded = await recordLessons(
      [lesson(), lesson({ jobId: "J02", kind: "tests", stage: "gate", reasons: ["coverage below 80%"] })],
      { stateDir: dir },
    );
    expect(recorded).toBe(2);
  });

  it("recording an empty night writes nothing and readLessons(0) reads none", async () => {
    const dir = await stateDir();
    expect(await recordLessons([], { stateDir: dir })).toBe(0);
    expect(await readLessons(5, { stateDir: dir })).toEqual([]);
    expect(await readLessons(0, { stateDir: dir })).toEqual([]);
  });

  it("a missing ledger directory reads as no lessons, not an error", async () => {
    const dir = path.join(await stateDir(), "never-written");
    expect(await readLessons(10, { stateDir: dir })).toEqual([]);
  });

  it("respects the limit and returns the most recent lessons", async () => {
    const dir = await stateDir();
    await recordLessons(
      [lesson({ jobId: "J01" }), lesson({ jobId: "J02" }), lesson({ jobId: "J03" })],
      { stateDir: dir, now: () => new Date(0) },
    );
    const read = await readLessons(2, { stateDir: dir });
    expect(read.map((l) => l.jobId)).toEqual(["J03", "J02"]);
  });
});
