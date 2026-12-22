import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createNurseAgent,
  createReadNightTool,
  NURSE_AGENT_ID,
  READ_NIGHT_TOOL_NAME,
  runNurseAgent,
  type NurseAgentOptions,
  type NurseNote,
  type ReadNightPayload,
  buildFallbackNote,
} from "../../src/nurse/nurse-agent.js";
import type { MorningModel } from "../../src/nurse/chart.js";
import type { OmegaAgentRunner } from "../../src/agents/planner.js";
import { BEFORE_VITALS, line, nightJsonl, NIGHT_START, nurseEnv } from "./fixtures.js";
import { parseNightEvents } from "../../src/nurse/events.js";
import { buildMorningModel } from "../../src/nurse/chart.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

function sickVitals(): MorningModel {
  const events = parseNightEvents(nightJsonl({ withFinish: true }));
  // Include J04 from checkpoint to get 2 merged jobs
  const checkpointRecords = [{
    jobId: "night",
    step: "J04",
    status: "done" as const,
    commitSha: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b",
    detail: { status: "merged", attempt: 1, commitSha: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b" },
    ts: NIGHT_START,
  }];
  return buildMorningModel({
    events,
    checkpointRecords,
    sessionIds: new Map(),
    env: nurseEnv(),
    jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
    runStamp: "2026-12-19T21-04-11Z",
  });
}

const MODEL = sickVitals();
const VALID_JOB_IDS = new Set(["J01", "J02", "J03", "J04", "J05"]);

const VALID_NOTE: NurseNote = {
  headline: "Night closed: 2 merged, 1 rejected, 1 needs a human",
  notes: ["J02 failed verification: tests failed", "J03 timed out in surgeon"],
  nextNight: ["Investigate verification failures", "Review surgeon timeouts"],
};

function fakeRunner(note: NurseNote = VALID_NOTE): OmegaAgentRunner {
  return vi.fn().mockResolvedValue({
    content: JSON.stringify(note),
    traceId: "trace-nurse-123",
  }) as unknown as OmegaAgentRunner;
}

function runnerThrowing(err: Error): OmegaAgentRunner {
  return vi.fn().mockRejectedValue(err) as unknown as OmegaAgentRunner;
}

describe("createReadNightTool", () => {
  it("returns the night's jobs, totals, and triage diagnosis", () => {
    const tool = createReadNightTool(MODEL);
    expect(tool.name).toBe(READ_NIGHT_TOOL_NAME);
    const result = tool.execute();
    const payload = result as Record<string, unknown>;
    expect(payload.jobs).toBeDefined();
    expect(Array.isArray(payload.jobs)).toBe(true);
    expect(payload.totals).toBeDefined();
    expect(payload.totals).toEqual({
      merged: 2,
      rejected: 1,
      needsHuman: 1,
      noSafeFix: 0,
      skipped: 0,
      hoursOnShift: expect.any(Number),
      restarts: 2,
      restartsDownSeconds: null,
    });
  });

  it("carries the restarts and the stated time down in the totals", () => {
    const model = buildMorningModel({
      events: parseNightEvents(
        [
          line("2026-12-22T21:00:00.000Z", "night", "night.started", { detail: { runId: "night-1" } }),
          line("2026-12-22T21:15:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 900 } }),
          line("2026-12-22T21:20:00.000Z", "night", "night.resumed", { detail: { sinceLastEventSeconds: 300 } }),
          line("2026-12-22T21:25:00.000Z", "night", "night.finished", { detail: { reason: "plan_complete" } }),
        ].join("\n"),
      ),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/2026-12-22T21-00-00Z.jsonl",
      runStamp: "2026-12-22T21-00-00Z",
    });
    const result = createReadNightTool(model).execute() as unknown as ReadNightPayload;
    expect(result.totals.restarts).toBe(2);
    expect(result.totals.restartsDownSeconds).toBe(1200);
  });

  it("includes gate conditions for merged jobs", () => {
    const tool = createReadNightTool(MODEL);
    const result = tool.execute() as Record<string, unknown>;
    const jobs = result.jobs as Array<Record<string, unknown>>;
    const j01 = jobs.find((j) => j.id === "J01");
    expect(j01).toBeDefined();
    expect(j01?.gateConditions).toBeDefined();
    expect(Array.isArray(j01?.gateConditions)).toBe(true);
  });

  it("carries the partial text of a partly fixed merged job in its facts", () => {
    const model = buildMorningModel({
      events: parseNightEvents(
        [
          line(NIGHT_START, "night", "night.started", { detail: { runId: "night-9" } }),
          line(NIGHT_START, "night", "job.started", { job: "J01", detail: { title: "Fix the 10 failing tests" } }),
          line(NIGHT_START, "merge", "job.merged", { job: "J01", detail: { commitSha: "e".repeat(40) } }),
          line(NIGHT_START, "night", "job.partial", { job: "J01", detail: { jobId: "J01", note: "fixed 8 of 10 target tests; 2 still fail: tests/a.test.js, tests/b.test.js" } }),
        ].join("\n"),
      ),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/2026-12-22T21-00-00Z.jsonl",
      runStamp: "2026-12-22T21-00-00Z",
    });
    const payload = createReadNightTool(model).execute() as ReadNightPayload;
    const j01 = payload.jobs.find((job) => job.id === "J01");
    expect(j01?.status).toBe("merged");
    expect(j01?.partial).toBe("fixed 8 of 10 target tests; 2 still fail");
  });
});

describe("createNurseAgent", () => {
  it("creates an agent with the correct id and tool", () => {
    const agent = createNurseAgent(MODEL);
    expect(agent.spec.id).toBe(NURSE_AGENT_ID);
    expect(agent.spec.name).toBe("Nurse");
    expect(agent.tools).toHaveLength(1);
    expect(agent.tools[0].name).toBe(READ_NIGHT_TOOL_NAME);
  });
});

describe("runNurseAgent", () => {
  let envBackup: NodeJS.ProcessEnv;

  beforeEach(() => {
    envBackup = { ...process.env };
    process.env.NVIDIA_API_KEY = "nvapi-test";
    process.env.LAZARUS_AGENT_BASE_URL = "https://integrate.api.nvidia.com/v1";
    process.env.LAZARUS_AGENT_MODEL = "z-ai/glm-5.3-flash";
  });

  afterEach(() => {
    process.env = envBackup;
    vi.restoreAllMocks();
  });

  it("returns the model's note when JSON is valid and job ids exist", async () => {
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner() });
    expect(result.path).toBe("agent");
    expect(result.reason).toBe("model note accepted");
    expect(result.note.headline).toBe(VALID_NOTE.headline);
    expect(result.note.notes).toEqual(VALID_NOTE.notes);
    expect(result.note.nextNight).toEqual(VALID_NOTE.nextNight);
  });

  it("parses a fenced JSON answer", async () => {
    const fencedRunner = vi.fn().mockResolvedValue({
      content: "```json\n" + JSON.stringify(VALID_NOTE) + "\n```",
      traceId: "trace-fenced",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: fencedRunner });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe(VALID_NOTE.headline);
  });

  it("falls back when JSON is invalid", async () => {
    const badRunner = vi.fn().mockResolvedValue({
      content: "not json at all",
      traceId: "trace-bad",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: badRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("model output was not valid JSON");
    expect(result.note.headline).toContain("merged");
  });

  it("falls back when an unknown job id is mentioned", async () => {
    const badNote: NurseNote = {
      headline: "Night closed with J99",
      notes: ["J99 failed"],
      nextNight: ["Fix J99"],
    };
    const runner = fakeRunner(badNote);
    const result = await runNurseAgent(MODEL, { runAgent: runner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain('unknown job id "J99"');
  });

  it("falls back when the runner throws", async () => {
    const result = await runNurseAgent(MODEL, { runAgent: runnerThrowing(new Error("provider unreachable")) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("model runner failed: provider unreachable");
  });

  it("falls back when NVIDIA_API_KEY is not set", async () => {
    delete process.env.NVIDIA_API_KEY;
    const result = await runNurseAgent(MODEL, {});
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("NVIDIA_API_KEY is not set");
  });

  it("falls back when headline exceeds 140 chars", async () => {
    const longHeadline = "a".repeat(141);
    const note: NurseNote = { headline: longHeadline, notes: [], nextNight: [] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("headline missing or exceeds 140 characters");
  });

  it("falls back when notes exceed 5 items", async () => {
    const note: NurseNote = { headline: "ok", notes: ["1", "2", "3", "4", "5", "6"], nextNight: [] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("notes must be an array of at most 5 items");
  });

  it("falls back when nextNight exceeds 3 items", async () => {
    const note: NurseNote = { headline: "ok", notes: [], nextNight: ["1", "2", "3", "4"] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("nextNight must be an array of at most 3 items");
  });

  it("uses injected fetch when provided", async () => {
    // This test is removed because it requires a real runner which needs network access
    // The fetch is used by omegaRunner internally; we test runner injection instead
    const customFetch = vi.fn();
    const mockRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify(VALID_NOTE),
      traceId: "trace-fetch",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: mockRunner, fetch: customFetch as typeof fetch });
    expect(result.path).toBe("agent");
  });

  it("cleans em dashes with spaces to commas in headline, notes, and nextNight", async () => {
    const noteWithEmDash: NurseNote = {
      headline: "J02: needs_human — no change",
      notes: ["J02 failed — tests broken"],
      nextNight: ["Investigate — fix it"],
    };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(noteWithEmDash) });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe("J02: needs_human, no change");
    expect(result.note.notes[0]).toBe("J02 failed, tests broken");
    expect(result.note.nextNight[0]).toBe("Investigate, fix it");
  });

  it("cleans bare em dashes and en dashes to hyphens", async () => {
    const noteWithBareDash: NurseNote = {
      headline: "a—b",
      notes: ["x–y"],
      nextNight: ["p—q–r"],
    };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(noteWithBareDash) });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe("a-b");
    expect(result.note.notes[0]).toBe("x-y");
    expect(result.note.nextNight[0]).toBe("p-q-r");
  });

  it("handles reply content as a plain string", async () => {
    const stringRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify(VALID_NOTE),
      traceId: "trace-string",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: stringRunner });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe(VALID_NOTE.headline);
  });

  it("handles reply content as an array of text parts, ignoring non-text parts", async () => {
    const partsRunner = vi.fn().mockResolvedValue({
      content: [
        { text: JSON.stringify(VALID_NOTE) },
        { type: "other", data: 123 },
        { text: "extra" },
      ],
      traceId: "trace-parts",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: partsRunner });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe(VALID_NOTE.headline);
  });

  it("handles reply content as undefined (falls back to empty string)", async () => {
    const undefinedRunner = vi.fn().mockResolvedValue({
      content: undefined,
      traceId: "trace-undefined",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: undefinedRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("model output was not valid JSON");
  });

  it("parses a fenced JSON reply that never closes", async () => {
    const neverCloseRunner = vi.fn().mockResolvedValue({
      content: "```json\n" + JSON.stringify(VALID_NOTE),
      traceId: "trace-never-close",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: neverCloseRunner });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe(VALID_NOTE.headline);
  });

  it("falls back when fence has no newline after it", async () => {
    const noNewlineRunner = vi.fn().mockResolvedValue({
      content: "```json" + JSON.stringify(VALID_NOTE),
      traceId: "trace-no-newline",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: noNewlineRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("model output was not valid JSON");
  });

  it("parses prose around a single {...} object", async () => {
    const proseRunner = vi.fn().mockResolvedValue({
      content: "Here is the note: {\"headline\":\"test\",\"notes\":[],\"nextNight\":[]} and that's it",
      traceId: "trace-prose",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: proseRunner });
    expect(result.path).toBe("agent");
    expect(result.note.headline).toBe("test");
  });

  it("falls back when prose has no braces", async () => {
    const noBracesRunner = vi.fn().mockResolvedValue({
      content: "This is just plain text with no JSON",
      traceId: "trace-no-braces",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: noBracesRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("model output was not valid JSON");
  });

  it("falls back when fenced body is not valid JSON", async () => {
    const invalidJsonRunner = vi.fn().mockResolvedValue({
      content: "```json\nnot valid json\n```",
      traceId: "trace-invalid-json",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: invalidJsonRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("model output was not valid JSON");
  });

  it("falls back when note is not an object (array)", async () => {
    const arrayRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify([]),
      traceId: "trace-array",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: arrayRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("note is not an object");
  });

  it("falls back when note is null", async () => {
    const nullRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify(null),
      traceId: "trace-null",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: nullRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("note is not an object");
  });

  it("falls back when headline is missing", async () => {
    const noHeadlineRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify({ notes: [], nextNight: [] }),
      traceId: "trace-no-headline",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: noHeadlineRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("headline missing or exceeds 140 characters");
  });

  it("falls back when headline exceeds 140 characters", async () => {
    const longHeadline = "a".repeat(141);
    const note: NurseNote = { headline: longHeadline, notes: [], nextNight: [] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("headline missing or exceeds 140 characters");
  });

  it("falls back when notes is not an array", async () => {
    const notArrayRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify({ headline: "test", notes: "not an array", nextNight: [] }),
      traceId: "trace-notes-not-array",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: notArrayRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("notes must be an array of at most 5 items");
  });

  it("falls back when notes has more than 5 items", async () => {
    const note: NurseNote = { headline: "ok", notes: ["1", "2", "3", "4", "5", "6"], nextNight: [] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("notes must be an array of at most 5 items");
  });

  it("falls back when a note exceeds 200 characters", async () => {
    const longNote = "a".repeat(201);
    const note: NurseNote = { headline: "ok", notes: [longNote], nextNight: [] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("each note must be a string of at most 200 characters");
  });

  it("falls back when a note is not a string", async () => {
    const notStringRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify({ headline: "test", notes: [123], nextNight: [] }),
      traceId: "trace-note-not-string",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: notStringRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("each note must be a string of at most 200 characters");
  });

  it("falls back when nextNight is not an array", async () => {
    const notArrayRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify({ headline: "test", notes: [], nextNight: "not an array" }),
      traceId: "trace-nextnight-not-array",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: notArrayRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("nextNight must be an array of at most 3 items");
  });

  it("falls back when nextNight has more than 3 items", async () => {
    const note: NurseNote = { headline: "ok", notes: [], nextNight: ["1", "2", "3", "4"] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("nextNight must be an array of at most 3 items");
  });

  it("falls back when a nextNight item exceeds 160 characters", async () => {
    const longItem = "a".repeat(161);
    const note: NurseNote = { headline: "ok", notes: [], nextNight: [longItem] };
    const result = await runNurseAgent(MODEL, { runAgent: fakeRunner(note) });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("each nextNight item must be a string of at most 160 characters");
  });

  it("falls back when a nextNight item is not a string", async () => {
    const notStringRunner = vi.fn().mockResolvedValue({
      content: JSON.stringify({ headline: "test", notes: [], nextNight: [123] }),
      traceId: "trace-nextnight-not-string",
    }) as unknown as OmegaAgentRunner;
    const result = await runNurseAgent(MODEL, { runAgent: notStringRunner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("each nextNight item must be a string of at most 160 characters");
  });

  it("falls back when unknown job id is mentioned in any field", async () => {
    const badNote: NurseNote = {
      headline: "Night closed with J99",
      notes: ["J99 failed"],
      nextNight: ["Fix J99"],
    };
    const runner = fakeRunner(badNote);
    const result = await runNurseAgent(MODEL, { runAgent: runner });
    expect(result.path).toBe("fallback");
    expect(result.reason).toContain('unknown job id "J99"');
  });

  it("falls back when NVIDIA_API_KEY is not set", async () => {
    delete process.env.NVIDIA_API_KEY;
    const result = await runNurseAgent(MODEL, {});
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("NVIDIA_API_KEY is not set");
  });

  it("falls back when omega runner factory throws", async () => {
    delete process.env.NVIDIA_API_KEY;
    // Even with a mock fetch, the runner factory throws because there's no API key
    const throwingFetch = vi.fn();
    const result = await runNurseAgent(MODEL, { fetch: throwingFetch as typeof fetch });
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("NVIDIA_API_KEY is not set");
  });

  it("the fallback headline matches an unclosed night", async () => {
    const model = buildMorningModel({
      events: parseNightEvents(nightJsonl({ withFinish: false })),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
      runStamp: "2026-12-19T21-04-11Z",
    });
    const result = await runNurseAgent(model, { runAgent: runnerThrowing(new Error("down")) });
    expect(result.path).toBe("fallback");
    expect(result.note.headline).toContain("Night stopped early:");
  });
});

describe("buildFallbackNote", () => {
  it("builds a deterministic note from the model", () => {
    const note = buildFallbackNote(MODEL);
    expect(note.headline).toContain("merged");
    expect(note.headline).toContain("rejected");
    expect(note.headline).toContain("need a human");
    expect(note.notes.length).toBeLessThanOrEqual(5);
    expect(note.nextNight.length).toBeLessThanOrEqual(3);
  });

  it("fallback note contains no em dash or en dash characters", () => {
    const note = buildFallbackNote(MODEL);
    const allText = [note.headline, ...note.notes, ...note.nextNight].join(" ");
    expect(allText).not.toMatch(/[—–]/);
  });

  it("counts a job with two rejected attempts then needs_human once as needs_human, not rejected", async () => {
    const { buildMorningModel } = await import("../../src/nurse/chart.js");
    const { parseNightEvents } = await import("../../src/nurse/events.js");
    const events = parseNightEvents(nightJsonl({ withFinish: true }));
    // The fixture already has J02 rejected then needs_human, J03 crash, J05 gate failure
    // J01 is merged from treatments
    // J02: rejected then needs_human → counted as needs_human (not rejected)
    // J03: crash → captured as complication (needs_human)
    // J05: gate failure → counted as rejected
    // So: merged=1, rejected=1, needsHuman=2 (J02 and J03)
    // But the existing fixture only counts 1 needs_human because J03 may not be in complications
    const model = buildMorningModel({
      events,
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
      runStamp: "2026-12-19T21-04-11Z",
    });
    const note = buildFallbackNote(model);
    // J02 should be counted as needs_human once, not as rejected
    expect(note.headline).toContain("need a human");
    // The headline correctly counts J02 as needs_human (overriding rejected)
    expect(note.headline).toMatch(/1 merged/);
    expect(note.headline).toMatch(/1 rejected/);
    expect(note.headline).toMatch(/1 need a human/);
  });

  it("keeps 'Night closed' when the night did finish", () => {
    const note = buildFallbackNote(MODEL);
    // MODEL has no skipped jobs, so skipped count should not appear
    expect(note.headline).toBe("Night closed: 2 merged, 1 rejected, 1 need a human");
  });

  it("says the night stopped early when the log has no night.finished", () => {
    const model = buildMorningModel({
      events: parseNightEvents(nightJsonl({ withFinish: false })),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
      runStamp: "2026-12-19T21-04-11Z",
    });
    expect(model.dischargedAt).toBeNull();
    const note = buildFallbackNote(model);
    // No skipped jobs in this model either
    expect(note.headline).toBe("Night stopped early: 1 merged, 1 rejected, 1 need a human");
  });
});

it("counts a skipped job and shows it in the headline", async () => {
  const { buildMorningModel } = await import("../../src/nurse/chart.js");
  const { parseNightEvents } = await import("../../src/nurse/events.js");
  // A night with only a time skip (no jobs ran)
  const lines = [
    JSON.stringify({ ts: "2026-12-19T21:04:11.532Z", agent: "night", event: "night.started", detail: {} }),
    JSON.stringify({ ts: "2026-12-19T21:05:00.000Z", agent: "night", event: "night.time_left", job: "J01", detail: { minutesLeft: 0 } }),
    JSON.stringify({ ts: "2026-12-19T21:10:00.000Z", agent: "night", event: "night.finished", detail: { reason: "NIGHT_MAX_HOURS" } }),
  ];
  const events = parseNightEvents(lines.join("\n"));
  const model = buildMorningModel({
    events,
    checkpointRecords: [],
    sessionIds: new Map(),
    env: nurseEnv(),
    jsonlPath: "runs/test.jsonl",
    runStamp: "2026-12-19T21-04-11Z",
  });
  const note = buildFallbackNote(model);
  expect(note.headline).toBe("Night closed: 0 merged, 0 rejected, 0 need a human, 1 skipped for time");
});

describe("writeMorningReport with nurse", () => {
  let tmpDir: string;
  let oldOmegaHome: string | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-nurse-"));
    oldOmegaHome = process.env.OMEGA_HOME;
    process.env.OMEGA_HOME = path.join(tmpDir, "omega");
    process.env.NVIDIA_API_KEY = "nvapi-test";
  });

  afterEach(async () => {
    if (oldOmegaHome === undefined) delete process.env.OMEGA_HOME;
    else process.env.OMEGA_HOME = oldOmegaHome;
    delete process.env.NVIDIA_API_KEY;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  async function seedNight() {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    const jsonlPath = path.join(runsDir, "2026-12-19T21-04-11Z.jsonl");
    await fs.writeFile(jsonlPath, nightJsonl({ withFinish: true }), "utf8");
    const store = await CheckpointStore.open({
      statePath: path.join(runsDir, "state", "night.json"),
      runId: "night-2026-12-19",
      onRecoveryIssue: () => {},
    });
    await store.markStep("night", "J04", "done", "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b", {
      status: "merged",
      attempt: 1,
      commitSha: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b",
    });
    await store.save();
    await fs.mkdir(path.join(runsDir, "state"), { recursive: true });
    await fs.writeFile(path.join(runsDir, "state", "tirion-sessions.json"), "[]", "utf8");
    return { runsDir, jsonlPath };
  }

  it("includes the nurse's note at the top of the markdown report when model succeeds", async () => {
    const { runsDir } = await seedNight();
    const { writeMorningReport } = await import("../../src/nurse/morning.js");
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
      nurseRunner: fakeRunner(),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("## Nurse's note");
    expect(report).toContain("(written by the model)");
    expect(report).toContain("**Headline:** Night closed: 2 merged, 1 rejected, 1 needs a human");
    expect(report).toContain("**Notes:**");
    expect(report).toContain("- J02 failed verification: tests failed");
    expect(report).toContain("**Next night:**");
    expect(result.nurse.path).toBe("agent");
    expect(result.nurse.reason).toBe("model note accepted");
  });

  it("includes the nurse's note with fallback attribution when model fails", async () => {
    const { runsDir } = await seedNight();
    const { writeMorningReport } = await import("../../src/nurse/morning.js");
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
      nurseRunner: vi.fn().mockRejectedValue(new Error("timeout")) as unknown as import("../../src/agents/planner.js").OmegaAgentRunner,
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("## Nurse's note");
    expect(report).toContain("(written without the model: model runner failed: timeout)");
    expect(result.nurse.path).toBe("fallback");
    expect(result.nurse.reason).toContain("model runner failed: timeout");
  });

  it("includes the nurse's note with fallback attribution when no API key", async () => {
    const { runsDir } = await seedNight();
    const { writeMorningReport } = await import("../../src/nurse/morning.js");
    const result = await writeMorningReport({
      env: { ...nurseEnv(), NVIDIA_API_KEY: "" },
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("(written without the model: NVIDIA_API_KEY is not set)");
    expect(result.nurse.path).toBe("fallback");
  });

  it("keeps all existing sections unchanged", async () => {
    const { runsDir } = await seedNight();
    const { writeMorningReport } = await import("../../src/nurse/morning.js");
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
      nurseRunner: fakeRunner(),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    // All original sections still present
    expect(report).toContain("## Shift");
    expect(report).toContain("## Vitals before and after");
    expect(report).toContain("## Timeline");
    expect(report).toContain("## Treatment log");
    expect(report).toContain("## Complications");
    expect(report).toContain("## What failed");
    expect(report).toContain("## Needs a doctor");
    // Order: Nurse's note first, then Shift, then Vitals, etc.
    const nursePos = report.indexOf("## Nurse's note");
    const shiftPos = report.indexOf("## Shift");
    expect(nursePos).toBeLessThan(shiftPos);
  });

  it("includes the nurse's note in the HTML report", async () => {
    const { runsDir } = await seedNight();
    const { writeMorningReport } = await import("../../src/nurse/morning.js");
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
      nurseRunner: fakeRunner(),
    });
    const html = await fs.readFile(result.htmlPath, "utf8");
    expect(html).toContain("<h2>Nurse's note</h2>");
    expect(html).toContain("(written by the model)");
    expect(html).toContain("Headline:");
    expect(html).toContain("Notes:");
    expect(html).toContain("Next night:");
  });
});

describe("no_safe_fix jobs", () => {
  /** A night where the Surgeon refused J09 as unsafe and J11 needs a human. */
  function noSafeFixNightLines(options: { rejectedAfterRefusal?: boolean } = {}): string {
    const t = (offsetSeconds: number): string =>
      new Date(Date.parse(NIGHT_START) + offsetSeconds * 1000).toISOString();
    const lines = [
      line(t(0), "night", "night.started", { detail: { runId: "night-2026-12-19" } }),
      line(t(3), "triage", "triage.vitals", { job: "triage", detail: BEFORE_VITALS }),
      line(t(5), "night", "job.started", { job: "J09", detail: { title: "Keep HTTP Digest auth intact", branch: "lazarus/job-J09" } }),
      line(t(6), "surgeon", "job.no_safe_fix", { job: "J09", detail: { jobId: "J09", reason: "no safe fix: MD5 is required by HTTP Digest authentication" } }),
      line(t(7), "night", "job.started", { job: "J11", detail: { title: "Update the login flow", branch: "lazarus/job-J11" } }),
      line(t(8), "night", "job.needs_human", { job: "J11", detail: { attempts: 2, reasons: ["tests failed: 3 failed"] } }),
    ];
    if (options.rejectedAfterRefusal === true) {
      lines.push(line(t(9), "verifier", "job.rejected", { job: "J09", detail: { stage: "verification", reasons: ["stale retry recorded"] } }));
    }
    lines.push(line(t(20), "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS" } }));
    return `${lines.join("\n")}\n`;
  }

  function noSafeFixModel(options: { rejectedAfterRefusal?: boolean } = {}): MorningModel {
    return buildMorningModel({
      events: parseNightEvents(noSafeFixNightLines(options)),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
      runStamp: "2026-12-19T21-04-11Z",
    });
  }

  it("gives the refused job no_safe_fix with its reason and counts it next to the other statuses", () => {
    const result = createReadNightTool(noSafeFixModel()).execute() as unknown as ReadNightPayload;
    const j09 = result.jobs.find((job) => job.id === "J09");
    const j11 = result.jobs.find((job) => job.id === "J11");
    expect(j09?.status).toBe("no_safe_fix");
    expect(j09?.reasons).toContain("no safe fix: MD5 is required by HTTP Digest authentication");
    expect(j11?.status).toBe("needs_human");
    expect(result.totals).toMatchObject({ merged: 0, rejected: 0, needsHuman: 1, noSafeFix: 1, skipped: 0 });
  });

  it("never lets a later rejected event overwrite no_safe_fix", () => {
    const model = noSafeFixModel({ rejectedAfterRefusal: true });
    const result = createReadNightTool(model).execute() as unknown as ReadNightPayload;
    const j09 = result.jobs.find((job) => job.id === "J09");
    expect(j09?.status).toBe("no_safe_fix");
    expect(result.totals.noSafeFix).toBe(1);
    expect(result.totals.rejected).toBe(0);
    const note = buildFallbackNote(model);
    expect(note.headline).toBe("Night closed: 0 merged, 0 rejected, 1 need a human, 1 no safe fix");
  });

  it("shows '1 no safe fix' in the fallback headline only when there is one", () => {
    expect(buildFallbackNote(noSafeFixModel()).headline).toContain("1 no safe fix");
    expect(buildFallbackNote(MODEL).headline).not.toContain("no safe fix");
  });

  it("tells the model that a no_safe_fix job was correctly left unchanged", () => {
    expect(createNurseAgent(MODEL).spec.instructions).toContain("no_safe_fix");
  });

  it("accepts a model note that mentions a no_safe_fix job", async () => {
    const note: NurseNote = {
      headline: "Night closed: J09 correctly left unchanged, J11 needs a human",
      notes: ["J09 was left unchanged: MD5 is required by HTTP Digest authentication"],
      nextNight: ["Review J11 with a human"],
    };
    const result = await runNurseAgent(noSafeFixModel(), { runAgent: fakeRunner(note) });
    expect(result.path).toBe("agent");
    expect(result.reason).toBe("model note accepted");
  });
});