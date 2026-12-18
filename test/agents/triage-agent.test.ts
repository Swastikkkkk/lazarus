import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createReadVitalsTool,
  createTriageAgent,
  diagnoseWithAgent,
  deterministicDiagnosis,
  omegaRunner,
  TRIAGE_AGENT_ID,
  TRIAGE_SYSTEM_PROMPT,
  READ_VITALS_TOOL_NAME,
  type TriageDiagnosis,
} from "../../src/agents/triage-agent.js";
import type { PatientVitals } from "../../src/agents/triage.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

// The runner factory is not injectable through TriageAgentOptions; mock the
// module so its factory-failure fallbacks are reachable without the SDK.
vi.mock("../../src/agents/planner-agent.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/agents/planner-agent.js")>();
  return { ...actual, omegaRunner: vi.fn() };
});

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-triage-agent-"));
  previousOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega");
});

afterEach(async () => {
  if (previousOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = previousOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function healthyVitals(): PatientVitals {
  return {
    patient: { repoUrl: "https://example.test/patient.git", branch: "main", repoPath: "/tmp/patient" },
    install: { command: "npm ci", exitCode: 0, ok: true },
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 10, failed: 0, parsed: true },
    audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
    outdated: { count: 0, names: [] },
    sonar: { status: "missing_config", missing: [] },
    recordedAt: "2026-12-19T21:00:00.000Z",
  };
}

function sickVitals(): PatientVitals {
  return {
    patient: { repoUrl: "https://example.test/patient.git", branch: "main", repoPath: "/tmp/patient" },
    install: { command: "npm ci", exitCode: 1, ok: false },
    build: { command: "npm run build", exitCode: 1, ok: false },
    tests: { command: "npm test", exitCode: 1, passed: 5, failed: 3, parsed: true },
    audit: { counts: { info: 0, low: 0, moderate: 0, high: 2, critical: 1 }, packages: ["pkg1", "pkg2"] },
    outdated: { count: 5, names: ["pkg-a", "pkg-b", "pkg-c", "pkg-d", "pkg-e"] },
    sonar: { status: "ok", metrics: { bugs: 4, vulnerabilities: 2, codeSmells: 10, securityHotspots: 1, coverage: 80 } },
    recordedAt: "2026-12-19T21:00:00.000Z",
  };
}

function openLogger() {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: () => new Date("2026-12-19T21:00:00.000Z") });
}

async function eventsOf(logger: JsonlLogger) {
  await logger.flush();
  const text = await fs.readFile(logger.jsonlPath, "utf8");
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

describe("createReadVitalsTool", () => {
  it("returns a tool with the correct name and description", () => {
    const vitals = healthyVitals();
    const tool = createReadVitalsTool({ vitals });
    expect(tool.name).toBe(READ_VITALS_TOOL_NAME);
    expect(tool.description).toContain("Triage vitals");
  });

  it("execute returns the vitals passed in", async () => {
    const vitals = healthyVitals();
    const tool = createReadVitalsTool({ vitals });
    const result = await tool.execute({});
    expect(result).toEqual({ vitals });
  });
});

describe("createTriageAgent", () => {
  it("returns an agent with the correct id and system prompt", () => {
    const vitals = healthyVitals();
    const agent = createTriageAgent({ vitals });
    expect(agent.spec.id).toBe(TRIAGE_AGENT_ID);
    expect(agent.spec.instructions).toBe(TRIAGE_SYSTEM_PROMPT);
    expect(agent.spec.tools).toHaveLength(1);
  });
});

describe("deterministicDiagnosis", () => {
  it("returns healthy summary when all vitals are ok", () => {
    const diag = deterministicDiagnosis(healthyVitals());
    expect(diag.summary).toBe("All vitals are healthy.");
    expect(diag.risks).toEqual([]);
    expect(diag.focus).toEqual([]);
  });

  it("reports install failure", () => {
    const vitals = healthyVitals();
    vitals.install = { command: "npm ci", exitCode: 1, ok: false };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("install failed");
    expect(diag.risks.some((r) => r.includes("install failed"))).toBe(true);
    expect(diag.focus).toContain("build");
  });

  it("does not report an install with a null exit code as failed when it is ok", () => {
    const vitals = healthyVitals();
    vitals.install = { command: "npm ci", exitCode: null, ok: true };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toBe("All vitals are healthy.");
    expect(diag.risks).toEqual([]);
    expect(diag.focus).not.toContain("build");
  });

  it("reports the install failure exit code", () => {
    const vitals = healthyVitals();
    vitals.install = { command: "npm ci", exitCode: 2, ok: false };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("install failed");
    expect(diag.risks).toContain("install failed: exit 2");
    expect(diag.focus).toContain("build");
  });

  it("reports build failure", () => {
    const vitals = healthyVitals();
    vitals.build = { command: "npm run build", exitCode: 1, ok: false };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("build failed");
    expect(diag.risks.some((r) => r.includes("build failed"))).toBe(true);
    expect(diag.focus).toContain("build");
  });

  it("does not report a skipped build as failed", () => {
    const vitals = healthyVitals();
    vitals.build = { command: null, exitCode: null, ok: true, note: "no build script; build skipped" };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toBe("All vitals are healthy.");
    expect(diag.risks).toEqual([]);
    expect(diag.focus).not.toContain("build");
  });

  it("reports the build failure exit code", () => {
    const vitals = healthyVitals();
    vitals.build = { command: "npm run build", exitCode: 2, ok: false };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("build failed");
    expect(diag.risks).toContain("build failed: exit 2");
    expect(diag.focus).toContain("build");
  });

  it("reports test failures", () => {
    const vitals = healthyVitals();
    vitals.tests = { command: "npm test", exitCode: 1, passed: 5, failed: 3, parsed: true };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("3 tests failed");
    expect(diag.risks.some((r) => r.includes("3 test"))).toBe(true);
    expect(diag.focus).toContain("tests");
  });

  it("reports audit advisories", () => {
    const vitals = healthyVitals();
    vitals.audit = { counts: { info: 0, low: 0, moderate: 0, high: 2, critical: 1 }, packages: ["pkg1", "pkg2"] };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("audit advisories");
    expect(diag.risks.some((r) => r.includes("1 critical, 2 high"))).toBe(true);
    expect(diag.focus).toContain("security");
  });

  it("reports outdated packages", () => {
    const vitals = healthyVitals();
    vitals.outdated = { count: 5, names: ["pkg-a", "pkg-b", "pkg-c", "pkg-d", "pkg-e"] };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("5 outdated");
    expect(diag.risks.some((r) => r.includes("5 outdated packages"))).toBe(true);
    expect(diag.focus).toContain("deps");
  });

  it("reports sonar bugs", () => {
    const vitals = healthyVitals();
    vitals.sonar = { status: "ok", metrics: { bugs: 4, vulnerabilities: 2, codeSmells: 10, securityHotspots: 1, coverage: 80 } };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("4 bugs");
    expect(diag.risks.some((r) => r.includes("4 SonarQube bugs"))).toBe(true);
    expect(diag.focus).toContain("bugs");
  });

  it("reports sonar code smells", () => {
    const vitals = healthyVitals();
    vitals.sonar = { status: "ok", metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 10, securityHotspots: 1, coverage: 80 } };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("10 smells");
    expect(diag.risks.some((r) => r.includes("10 SonarQube code smells"))).toBe(true);
    expect(diag.focus).toContain("smells");
  });

  it("deduplicates focus concerns", () => {
    const vitals = sickVitals();
    const diag = deterministicDiagnosis(vitals);
    const uniqueFocus = Array.from(new Set(diag.focus));
    expect(diag.focus).toEqual(uniqueFocus);
  });

  it("treats null test counts as no failures", () => {
    const vitals = healthyVitals();
    vitals.tests = { command: "npm test", exitCode: null, passed: null, failed: null, parsed: false };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toBe("All vitals are healthy.");
    expect(diag.risks).toEqual([]);
    expect(diag.focus).toEqual([]);
  });

  it("treats missing Sonar metrics as no findings", () => {
    const vitals = healthyVitals();
    vitals.sonar = {
      status: "ok",
      metrics: { bugs: null, vulnerabilities: null, codeSmells: null, securityHotspots: null, coverage: null },
    };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toBe("All vitals are healthy.");
    expect(diag.focus).toEqual([]);
  });

  it("reports audit advisories when only high findings exist", () => {
    const vitals = healthyVitals();
    vitals.audit = { counts: { info: 0, low: 0, moderate: 0, high: 3, critical: 0 }, packages: ["pkg1"] };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("audit advisories");
    expect(diag.risks).toContain("0 critical, 3 high audit advisories");
    expect(diag.focus).toContain("security");
  });
});

describe("diagnoseWithAgent", () => {
  const validDiagnosis: TriageDiagnosis = {
    summary: "Build fails and tests are flaky.",
    risks: ["npm ci exits 1", "3 tests fail intermittently"],
    focus: ["build", "tests"],
  };

  const fencedValidDiagnosis = `\`\`\`json\n${JSON.stringify(validDiagnosis)}\n\`\`\``;

  function fakeRunner(response: string) {
    return vi.fn(async () => ({ content: response, traceId: "trace-123" }));
  }

  it("uses valid model JSON directly", async () => {
    const runner = fakeRunner(JSON.stringify(validDiagnosis));
    const { diagnosis, path, reason, traceId } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("agent");
    expect(reason).toBe("model diagnosis accepted");
    expect(diagnosis).toEqual(validDiagnosis);
    expect(traceId).toBe("trace-123");
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it("parses fenced JSON from model output", async () => {
    const runner = fakeRunner(fencedValidDiagnosis);
    const { diagnosis, path } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("agent");
    expect(diagnosis).toEqual(validDiagnosis);
  });

  it("falls back with reason when JSON is invalid", async () => {
    const runner = fakeRunner("not json at all");
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("model output was not valid JSON");
    expect(diagnosis.summary).toContain("install failed");
  });

  it("falls back with reason when focus has unknown concern", async () => {
    const badFocus = { ...validDiagnosis, focus: ["build", "unknown"] };
    const runner = fakeRunner(JSON.stringify(badFocus));
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("known concern");
  });

  it("falls back when NVIDIA_API_KEY is not set", async () => {
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: {} }, // No NVIDIA_API_KEY
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("no NVIDIA_API_KEY");
    expect(diagnosis.summary).toContain("install failed");
  });

  it("falls back when runner throws", async () => {
    const runner = vi.fn(async () => {
      throw new Error("provider down");
    });
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("omega runner failed");
    expect(diagnosis.summary).toContain("install failed");
  });

  it("joins text parts of a content array and ignores parts without text", async () => {
    const runner = vi.fn(async () => ({
      content: [
        { type: "event", name: "progress", payload: {} },
        { type: "text", text: JSON.stringify(validDiagnosis) },
      ],
      traceId: "trace-parts",
    }));
    const { diagnosis, path, reason, traceId } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("agent");
    expect(reason).toBe("model diagnosis accepted");
    expect(diagnosis).toEqual(validDiagnosis);
    expect(traceId).toBe("trace-parts");
  });

  it("falls back with the bare invalid-JSON reason when content is undefined", async () => {
    const runner = vi.fn(async () => ({ content: undefined, traceId: "trace-none" }));
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toBe("model output was not valid JSON");
    expect(diagnosis.summary).toContain("install failed");
  });

  it("parses JSON embedded in prose before and after the object", async () => {
    const runner = fakeRunner(`Sure, here it is: ${JSON.stringify(validDiagnosis)} Hope that helps.`);
    const { diagnosis, path } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("agent");
    expect(diagnosis).toEqual(validDiagnosis);
  });

  it("parses the contents of a fence that never closes", async () => {
    const runner = fakeRunner(`\`\`\`json\n${JSON.stringify(validDiagnosis)}`);
    const { diagnosis, path } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("agent");
    expect(diagnosis).toEqual(validDiagnosis);
  });

  it("falls back when a fence has no newline after it", async () => {
    const runner = fakeRunner(`\`\`\`json${JSON.stringify(validDiagnosis)}`);
    const { path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("model output was not valid JSON");
  });

  it("falls back on plain prose with no braces", async () => {
    const runner = fakeRunner("I could not diagnose the patient.");
    const { path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("model output was not valid JSON: I could not diagnose the patient.");
  });

  it("falls back when prose around the object still leaves invalid JSON", async () => {
    const runner = fakeRunner("Diagnosis: {summary: nope} done.");
    const { path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("model output was not valid JSON");
  });

  it("falls back when the whole reply is one unparseable object", async () => {
    const runner = fakeRunner("{summary: nope}");
    const { path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toContain("model output was not valid JSON");
  });

  it.each([
    ["diagnosis is an array", "[]", "diagnosis is not an object"],
    ["diagnosis is null", "null", "diagnosis is not an object"],
    ["diagnosis is a number", "42", "diagnosis is not an object"],
    ["summary is missing", JSON.stringify({ risks: [], focus: [] }), "summary is missing or not a string"],
    ["summary is blank", JSON.stringify({ summary: "   ", risks: [], focus: [] }), "summary is missing or not a string"],
    ["summary is too long", JSON.stringify({ summary: "a".repeat(401), risks: [], focus: [] }), "summary exceeds 400 characters (401)"],
    ["risks is not an array", JSON.stringify({ summary: "s", risks: "none", focus: [] }), "risks is not an array"],
    ["risks has too many items", JSON.stringify({ summary: "s", risks: ["1", "2", "3", "4", "5", "6"], focus: [] }), "risks has 6 items, maximum is 5"],
    ["a risk is not a string", JSON.stringify({ summary: "s", risks: ["ok", 7], focus: [] }), "risks[1] is not a string"],
    ["a risk is too long", JSON.stringify({ summary: "s", risks: ["a".repeat(161)], focus: [] }), "risks[0] exceeds 160 characters (161)"],
    ["focus is not an array", JSON.stringify({ summary: "s", risks: [], focus: "build" }), "focus is not an array"],
    ["a focus entry is not a string", JSON.stringify({ summary: "s", risks: [], focus: ["build", 3] }), "focus[1] is not a string"],
    ["a focus entry is unknown", JSON.stringify({ summary: "s", risks: [], focus: ["build", "networking"] }), "focus[1] is not a known concern: networking"],
  ])("falls back when the model reply %s", async (_label, reply, expectedReason) => {
    const runner = fakeRunner(reply);
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toBe(`validation failed: ${expectedReason}`);
    expect(diagnosis.summary).toContain("install failed");
  });

  it("falls back with the no-key reason when the runner factory reports a missing key", async () => {
    vi.mocked(omegaRunner).mockRejectedValue(new Error("NVIDIA_API_KEY is not set; the agent planner has no model provider"));
    const { diagnosis, path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" } },
    );
    expect(path).toBe("fallback");
    expect(reason).toBe("no NVIDIA_API_KEY; using deterministic diagnosis");
    expect(diagnosis.summary).toContain("install failed");
    expect(omegaRunner).toHaveBeenCalledWith({ NVIDIA_API_KEY: "nvapi-test" });
  });

  it("falls back when the runner factory fails for another reason", async () => {
    vi.mocked(omegaRunner).mockRejectedValue(new Error("provider bootstrap failed"));
    const { path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" } },
    );
    expect(path).toBe("fallback");
    expect(reason).toBe("omega runner failed: provider bootstrap failed");
  });

  it("skips the model under PLANNER_MODE=deterministic", async () => {
    const runner = fakeRunner(JSON.stringify(validDiagnosis));
    const { path, reason } = await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { PLANNER_MODE: "deterministic", NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner },
    );
    expect(path).toBe("fallback");
    expect(reason).toBe("agents disabled by PLANNER_MODE=deterministic");
    expect(runner).not.toHaveBeenCalled();
  });

  it("logs triage.diagnosis event", async () => {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    const logger = new JsonlLogger({ runsDir, now: () => new Date("2026-12-19T21:00:00.000Z") });
    const runner = fakeRunner(JSON.stringify(validDiagnosis));
    await diagnoseWithAgent(
      { vitals: sickVitals() },
      { env: { NVIDIA_API_KEY: "nvapi-test" }, runAgent: runner, logger },
    );
    await logger.flush();
    const events = await eventsOf(logger);
    const diagEvent = events.find((e) => e.event === "triage.diagnosis");
    expect(diagEvent).toBeDefined();
    expect(diagEvent?.detail?.path).toBe("agent");
    expect(diagEvent?.detail?.reason).toBe("model diagnosis accepted");
    expect(diagEvent?.detail?.summary).toBe(validDiagnosis.summary);
    expect(diagEvent?.detail?.risks).toEqual(validDiagnosis.risks);
    expect(diagEvent?.detail?.focus).toEqual(validDiagnosis.focus);
    expect(diagEvent?.detail?.traceId).toBe("trace-123");
  });
});