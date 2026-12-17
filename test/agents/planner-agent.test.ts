import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPlannerAgent,
  createReadVitalsTool,
  omegaRunner,
  planJobsWithAgent,
  planJobsWithMode,
  PLANNER_AGENT_ID,
  PLANNER_SYSTEM_PROMPT,
  READ_VITALS_TOOL_NAME,
  resolvePlannerMode,
} from "../../src/agents/planner-agent.js";
import { planJobs, type OmegaAgentRunner } from "../../src/agents/planner.js";
import type { PatientVitals } from "../../src/agents/triage.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-planner-agent-"));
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

// -- fixtures -----------------------------------------------------------------

const REPO_PATH = path.join("workspace", "target", "request");

/** Nothing wrong with the patient: no findings, so no candidate jobs. */
const HEALTHY: PatientVitals = {
  patient: { repoUrl: "https://github.com/Swastikkkkk/request.git", branch: "master", repoPath: REPO_PATH },
  install: { command: "npm ci", exitCode: 0, ok: true },
  build: { command: "npm run build", exitCode: 0, ok: true },
  tests: { command: "npm test", exitCode: 0, passed: 10, failed: 0, parsed: true },
  audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
  outdated: { count: 0, names: [] },
  sonar: {
    status: "ok",
    metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 0, securityHotspots: 0, coverage: 12.5 },
  },
  recordedAt: "2026-12-19T21:04:11.532Z",
};

/** The classic abandoned repo: everything is red. */
function sickVitals(): PatientVitals {
  return {
    ...HEALTHY,
    install: { command: "npm ci", exitCode: 1, ok: false },
    build: { command: "npm run build", exitCode: 2, ok: false },
    tests: { command: "npm test", exitCode: 1, passed: 8, failed: 2, parsed: true },
    audit: {
      counts: { info: 0, low: 0, moderate: 1, high: 1, critical: 0 },
      packages: ["tough-cookie"],
    },
    outdated: { count: 1, names: ["uuid"] },
    sonar: {
      status: "ok",
      metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 3, securityHotspots: 0, coverage: 12.5 },
    },
  };
}

const SICK = sickVitals();

/** A fake runner that returns one fixed string, recording its calls. */
function fakeRunner(content: string): OmegaAgentRunner {
  return vi.fn(async () => ({ content }));
}

const VALID_ORDERING = JSON.stringify([
  { id: "J02", kind: "build", title: "Make npm run build exit 0", priority: 1 },
  { id: "J01", kind: "build", title: "Make npm ci exit 0", priority: 2 },
]);

// -- read_vitals tool -----------------------------------------------------------

describe("createReadVitalsTool", () => {
  it("returns the vitals, the collected SonarQube issues and the open issues", async () => {
    const tool = createReadVitalsTool({
      vitals: SICK,
      openIssues: [{ number: 17, title: "Request hangs on redirects" }],
    });
    expect(tool.name).toBe(READ_VITALS_TOOL_NAME);

    const payload = (await tool.execute({} as never, undefined as never)) as Record<string, unknown>;
    expect(payload.vitals).toEqual(SICK);
    expect(payload.sonarIssues).toEqual(SICK.sonar);
    expect(payload.openIssues).toEqual([{ number: 17, title: "Request hangs on redirects" }]);
  });

  it("defaults the open issues to an empty list", async () => {
    const tool = createReadVitalsTool({ vitals: HEALTHY });
    const payload = (await tool.execute({} as never, undefined as never)) as Record<string, unknown>;
    expect(payload.openIssues).toEqual([]);
  });
});

// -- the Planner agent ----------------------------------------------------------

describe("createPlannerAgent", () => {
  it("defines the Planner with the ordering system prompt and the read_vitals tool", () => {
    const planner = createPlannerAgent({ vitals: SICK });
    expect(planner.spec.id).toBe(PLANNER_AGENT_ID);
    expect(planner.spec.name).toBe("Planner");
    expect(planner.spec.instructions).toBe(PLANNER_SYSTEM_PROMPT);
    expect(PLANNER_SYSTEM_PROMPT).toContain("You order repair jobs for a deprecated npm library.");
    expect(PLANNER_SYSTEM_PROMPT).toContain("Return only a JSON array of job objects with fields id, kind, title, and priority.");
    expect(PLANNER_SYSTEM_PROMPT).toContain("Never invent job ids that are not in the vitals.");
    expect(PLANNER_SYSTEM_PROMPT).toContain("Never include a job that touches .github/, tirion/ or docs/.");
    expect(planner.tools.map((tool) => tool.name)).toEqual([READ_VITALS_TOOL_NAME]);
  });
});

// -- planJobsWithAgent ----------------------------------------------------------

describe("planJobsWithAgent", () => {
  it("returns the model's ordering of the candidate jobs", async () => {
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(VALID_ORDERING) });

    expect(result.path).toBe("agent");
    expect(result.reason).toBe("model plan accepted");
    expect(result.droppedJobs).toEqual([]);
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    // The returned jobs are the candidate jobs themselves, so the night's
    // prompt contract stays the deterministic one.
    const deterministic = planJobs(SICK);
    expect(result.plan.jobs[0]).toEqual(deterministic.jobs[1]);
    expect(result.plan.jobs[1]).toEqual(deterministic.jobs[0]);
    expect(result.plan.totalFindings).toBe(deterministic.totalFindings);
    expect(result.plan.droppedCount).toBe(deterministic.totalFindings - 2);
  });

  it("reads the JSON array out of fenced model output", async () => {
    const fenced = "```json\n" + VALID_ORDERING + "\n```";
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(fenced) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
  });

  it("reads the answer out of content parts", async () => {
    const runner: OmegaAgentRunner = async () => ({
      content: [{ type: "text", text: VALID_ORDERING } as never],
    });
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: runner });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
  });

  it("falls back when the output is not valid JSON", async () => {
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner("not json at all") });

    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("model output was not valid JSON");
    expect(result.droppedJobs).toEqual([]);
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("falls back when the output is valid JSON but not an array", async () => {
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner('{"jobs": []}') });

    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("model output was not a JSON array");
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("falls back when no job survives validation", async () => {
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner("[]") });

    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("no job survived validation (0 dropped)");
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("falls back to the deterministic planner without a model runner", async () => {
    const result = await planJobsWithAgent({ vitals: SICK });

    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("no model runner provided");
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("falls back when the model runner fails", async () => {
    const runner: OmegaAgentRunner = async () => {
      throw new Error("provider unreachable");
    };
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: runner });

    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("model runner failed: provider unreachable");
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("drops the jobs that break the rules and keeps the rest in order", async () => {
    const mixed = JSON.stringify([
      { id: "J99", kind: "build", title: "Invented job", priority: 1 },
      "not an object",
      { id: "J01", kind: "tests", title: "Relabeled build job", priority: 2 },
      { id: "J02", kind: "build", title: "", priority: 3 },
      { id: "J03", kind: "tests", title: "Fix the 2 failing tests", priority: "high" },
      { id: "J01", kind: "build", title: "Make npm ci exit 0", priority: 4 },
      { id: "J03", kind: "tests", title: "Fix the 2 failing tests", priority: 5 },
      { id: "J04", kind: "security", title: "Edit .github/workflows/ci.yml", priority: 6 },
      { id: "J05", kind: "deps", title: "Update uuid to the latest version", priority: 7 },
    ]);
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(mixed) });

    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J01", "J03", "J05"]);
    expect(result.droppedJobs.map((drop) => drop.index)).toEqual([0, 1, 2, 3, 4, 7]);
    expect(result.droppedJobs[0]?.reason).toContain('unknown job id "J99"');
    expect(result.droppedJobs[1]?.reason).toBe("entry is not a job object");
    expect(result.droppedJobs[2]?.reason).toContain('does not match the candidate concern');
    expect(result.droppedJobs[3]?.reason).toContain('has no title');
    expect(result.droppedJobs[4]?.reason).toContain("no finite priority");
    expect(result.droppedJobs[5]?.reason).toContain("forbidden path");
  });

  it("ignores content parts that carry no text and falls back on empty content", async () => {
    const mixedParts: OmegaAgentRunner = async () => ({
      content: [{ type: "text", text: VALID_ORDERING } as never, 42 as never, null as never],
    });
    const mixed = await planJobsWithAgent({ vitals: SICK }, { runAgent: mixedParts });
    expect(mixed.path).toBe("agent");

    const empty: OmegaAgentRunner = async () => ({}) as never;
    const noContent = await planJobsWithAgent({ vitals: SICK }, { runAgent: empty });
    expect(noContent.path).toBe("fallback");
    expect(noContent.reason).toBe("model output was not valid JSON");
  });

  it("reads a fenced array even when the closing fence is missing", async () => {
    const unclosed = "```json\n" + VALID_ORDERING;
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(unclosed) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
  });

  it("drops entries that are null, arrays, or missing id or kind", async () => {
    const malformed = JSON.stringify([
      null,
      ["J01"],
      { kind: "build", title: "No id", priority: 1 },
      { id: "J01", title: "No kind", priority: 2 },
      { id: "J02", kind: "build", title: "Make npm run build exit 0", priority: 3 },
    ]);
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(malformed) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02"]);
    expect(result.droppedJobs.map((drop) => drop.index)).toEqual([0, 1, 2, 3]);
  });

  it("keeps the model's order for equal priorities", async () => {
    const tied = JSON.stringify([
      { id: "J02", kind: "build", title: "Make npm run build exit 0", priority: 2 },
      { id: "J01", kind: "build", title: "Make npm ci exit 0", priority: 2 },
    ]);
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(tied) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
  });

  it("caps the model's plan at the deterministic job cap", async () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      outdated: { count: 0, names: [] },
      audit: {
        counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
        packages: Array.from({ length: 70 }, (_, index) => `pkg-${index}`),
      },
    };
    const candidates = planJobs(vitals);
    expect(candidates.jobs.length).toBe(60);
    const everything = JSON.stringify(
      candidates.jobs.map((job, index) => ({ id: job.id, kind: job.concern, title: job.title, priority: index + 1 })),
    );
    const result = await planJobsWithAgent({ vitals }, { runAgent: fakeRunner(everything) });
    expect(result.plan.jobs.length).toBe(60);
  });
});

// -- the planner mode -----------------------------------------------------------

describe("resolvePlannerMode", () => {
  it("prefers PLANNER_MODE=deterministic even with the key set", () => {
    expect(resolvePlannerMode({ PLANNER_MODE: "deterministic", NVIDIA_API_KEY: "nvapi-x" })).toEqual({
      mode: "deterministic",
      reason: "PLANNER_MODE=deterministic",
    });
  });

  it("prefers PLANNER_MODE=agent even without the key", () => {
    expect(resolvePlannerMode({ PLANNER_MODE: "agent" })).toEqual({ mode: "agent", reason: "PLANNER_MODE=agent" });
  });

  it("defaults to agent when NVIDIA_API_KEY is set", () => {
    expect(resolvePlannerMode({ NVIDIA_API_KEY: "nvapi-x" })).toEqual({ mode: "agent", reason: "NVIDIA_API_KEY is set" });
  });

  it("defaults to deterministic when NVIDIA_API_KEY is not set", () => {
    expect(resolvePlannerMode({})).toEqual({ mode: "deterministic", reason: "NVIDIA_API_KEY is not set" });
  });

  it("reads the value case-insensitively and trims it", () => {
    expect(resolvePlannerMode({ PLANNER_MODE: "  Deterministic " }).mode).toBe("deterministic");
    expect(resolvePlannerMode({ PLANNER_MODE: "AGENT" }).mode).toBe("agent");
  });

  it("falls back to the default for an unknown value", () => {
    expect(resolvePlannerMode({ PLANNER_MODE: "chaos", NVIDIA_API_KEY: "nvapi-x" })).toEqual({
      mode: "agent",
      reason: "PLANNER_MODE=chaos is not a mode; defaulting to agent",
    });
    expect(resolvePlannerMode({ PLANNER_MODE: "chaos" })).toEqual({
      mode: "deterministic",
      reason: "PLANNER_MODE=chaos is not a mode and NVIDIA_API_KEY is not set",
    });
  });
});

// -- the real Omega runner --------------------------------------------------------

describe("omegaRunner", () => {
  it("loads omega-sdk's runAgent behind the seam type", async () => {
    const runner = await omegaRunner();
    expect(typeof runner).toBe("function");
  });

  it("planJobsWithMode uses the real runner and falls back on its echo answer", async () => {
    // No plannerRunner injected: the real omega-sdk runner loads. Its agent
    // runs on Omega's built-in echo model, which echoes the prompt back, so
    // the answer is not JSON and the deterministic planner takes over.
    const plan = await planJobsWithMode({ vitals: SICK, env: { NVIDIA_API_KEY: "nvapi-test" } });
    expect(plan).toEqual(planJobs(SICK));
  });
});
