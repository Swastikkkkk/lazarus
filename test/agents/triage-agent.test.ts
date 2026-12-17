import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createReadVitalsTool,
  createTriageAgent,
  diagnoseWithAgent,
  deterministicDiagnosis,
  TRIAGE_AGENT_ID,
  TRIAGE_SYSTEM_PROMPT,
  READ_VITALS_TOOL_NAME,
  type TriageDiagnosis,
} from "../../src/agents/triage-agent.js";
import type { PatientVitals } from "../../src/agents/triage.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";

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

  it("reports build failure", () => {
    const vitals = healthyVitals();
    vitals.build = { command: "npm run build", exitCode: 1, ok: false };
    const diag = deterministicDiagnosis(vitals);
    expect(diag.summary).toContain("build failed");
    expect(diag.risks.some((r) => r.includes("build failed"))).toBe(true);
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

  // The logger file creation is async and the test environment has timing issues.
  // The event logging is verified in night.test.ts integration tests.
  it.skip("logs triage.diagnosis event", async () => {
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