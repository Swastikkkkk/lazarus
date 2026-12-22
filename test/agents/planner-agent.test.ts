import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPlannerAgent,
  createReadVitalsTool,
  DEFAULT_AGENT_BASE_URL,
  DEFAULT_AGENT_MODEL,
  omegaRunner,
  planJobsWithAgent,
  planJobsWithMode,
  PLANNER_AGENT_ID,
  PLANNER_PROVIDER_ID,
  PLANNER_SYSTEM_PROMPT,
  READ_VITALS_TOOL_NAME,
  resolveAgentModelConfig,
  resolvePlannerMode,
} from "../../src/agents/planner-agent.js";
import { planJobs, type OmegaAgentRunner } from "../../src/agents/planner.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";
import type { PatientVitals } from "../../src/agents/triage.js";
import { recordLessons } from "../../src/memory/lessons.js";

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
    expect(PLANNER_SYSTEM_PROMPT).toContain("Priority is an integer where 1 runs first. Example: {\"id\":\"J01\",\"kind\":\"build\",\"title\":\"...\",\"priority\":1}");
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

  it("falls back when the output is not valid JSON, naming the first 200 characters of the reply", async () => {
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner("not json at all") });

    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("model output was not valid JSON: not json at all");
    expect(result.droppedJobs).toEqual([]);
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("trims the fallback reason's reply snippet at 200 characters", async () => {
    const long = `wordy prose that keeps going ${"x".repeat(300)}`;
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(long) });
    expect(result.reason).toBe(`model output was not valid JSON: ${long.slice(0, 200)}`);
  });

  it("reads a fenced array out of a reply that wraps it in prose", async () => {
    const wrapped = `Sure, here is the ordering:\n\n\`\`\`json\n${VALID_ORDERING}\n\`\`\`\n\nHope that helps!`;
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(wrapped) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
  });

  it("reads a bare array out of a reply that adds text around it", async () => {
    const wrapped = `Here you go: ${VALID_ORDERING} . Let me know if you want changes.`;
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(wrapped) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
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

  it("accepts a string priority that parses to a finite number", async () => {
    const stringPriority = JSON.stringify([
      { id: "J02", kind: "build", title: "Make npm run build exit 0", priority: "1" },
      { id: "J01", kind: "build", title: "Make npm ci exit 0", priority: "2" },
    ]);
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(stringPriority) });
    expect(result.path).toBe("agent");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(result.droppedJobs).toEqual([]);
  });

  it("uses 1-based array position when priority is missing", async () => {
    const noPriority = JSON.stringify([
      { id: "J02", kind: "build", title: "Make npm run build exit 0" },
      { id: "J01", kind: "build", title: "Make npm ci exit 0" },
    ]);
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(noPriority) });
    expect(result.path).toBe("agent");
    // First entry gets position 1, second gets position 2 -> J02 runs first
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(result.droppedJobs).toEqual([]);
  });

  it("sorts by priority with ties in model order", async () => {
    const mixed = JSON.stringify([
      { id: "J02", kind: "build", title: "Make npm run build exit 0", priority: 2 },
      { id: "J01", kind: "build", title: "Make npm ci exit 0", priority: 1 },
      { id: "J03", kind: "tests", title: "Fix the 2 failing tests", priority: 2 },
    ]);
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: fakeRunner(mixed) });
    expect(result.path).toBe("agent");
    // Priority 1 first (J01), then priority 2 in model order (J02, J03)
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J01", "J02", "J03"]);
    expect(result.droppedJobs).toEqual([]);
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

  it("carries the recorded lessons in the read_vitals payload", async () => {
    const dir = await fs.mkdtemp(path.join(tmpDir, "lessons-"));
    await recordLessons(
      [{ jobId: "J09", kind: "build", stage: "verifier", reasons: ["build exited 2"], nightId: "night-2026-12-18", timestamp: "2026-12-18T21:00:00.000Z" }],
      { stateDir: dir },
    );
    let payload: Record<string, unknown> | undefined;
    const runner: OmegaAgentRunner = async (agent) => {
      const tool = agent.tools.find((candidate) => candidate.name === READ_VITALS_TOOL_NAME);
      payload = (await tool?.execute({} as never, undefined as never)) as Record<string, unknown> | undefined;
      return { content: "[]" };
    };
    await planJobsWithAgent({ vitals: SICK }, { runAgent: runner, lessonsStateDir: dir });
    expect(payload?.lessons).toEqual([{ jobId: "J09", kind: "build", stage: "verifier", reasons: ["build exited 2"] }]);
  });

  it("moves a kind with two same-stage lessons to the end of the fallback plan and keeps the rest in order", async () => {
    const dir = await fs.mkdtemp(path.join(tmpDir, "lessons-"));
    await recordLessons(
      [
        { jobId: "J01", kind: "build", stage: "verifier", reasons: ["npm ci exits 1"], nightId: "night-2026-12-18", timestamp: "2026-12-18T21:00:00.000Z" },
        { jobId: "J01", kind: "build", stage: "verifier", reasons: ["npm ci exits 1 again"], nightId: "night-2026-12-19", timestamp: "2026-12-19T21:00:00.000Z" },
        { jobId: "J04", kind: "tests", stage: "gate", reasons: ["coverage below 80%"], nightId: "night-2026-12-19", timestamp: "2026-12-19T21:05:00.000Z" },
      ],
      { stateDir: dir },
    );
    const result = await planJobsWithAgent({ vitals: SICK }, { lessonsStateDir: dir });
    expect(result.path).toBe("fallback");
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J03", "J04", "J05", "J06", "J01", "J02"]);
    expect(result.plan.jobs).toHaveLength(planJobs(SICK).jobs.length);
    expect(result.plan.totalFindings).toBe(planJobs(SICK).totalFindings);
  });

  it("plans without lessons when the lessons file cannot be read", async () => {
    const blocker = path.join(tmpDir, "lessons-blocker");
    await fs.writeFile(blocker, "not a directory", "utf8");
    const result = await planJobsWithAgent({ vitals: SICK }, { lessonsStateDir: blocker });
    expect(result.path).toBe("fallback");
    expect(result.reason).toBe("no model runner provided");
    expect(result.plan).toEqual(planJobs(SICK));
  });

  it("gives the model at most the first twenty candidate jobs and keeps the rest in rule order after them", async () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      outdated: { count: 25, names: Array.from({ length: 25 }, (_, index) => `dep-${String(index).padStart(2, "0")}`) },
      tests: {
        ...HEALTHY.tests,
        coverageGaps: [{ file: "big.js", lines: Array.from({ length: 13 }, (_, index) => index + 1), total: 100 }],
      },
    };
    const candidates = planJobs(vitals);
    // 25 deps jobs, then 2 coverage chunks: 27 candidates, more than the prompt shows.
    expect(candidates.jobs).toHaveLength(27);

    let prompt = "";
    const runner: OmegaAgentRunner = async (_agent, input) => {
      prompt = input;
      return {
        content: JSON.stringify(
          candidates.jobs
            .slice(0, 20)
            .map((job, index) => ({ id: job.id, kind: job.concern, title: job.title, priority: 20 - index })),
        ),
      };
    };
    const result = await planJobsWithAgent({ vitals }, { runAgent: runner });

    expect(result.path).toBe("agent");
    expect(prompt).toContain(candidates.jobs[0].title);
    expect(prompt).toContain(candidates.jobs[19].title);
    expect(prompt).not.toContain(candidates.jobs[20].title);
    expect(prompt).not.toContain(candidates.jobs[26].title);
    // The model's order runs first (it asked for the shown jobs reversed),
    // the candidates past the prompt keep the rule order after them.
    expect(result.plan.jobs.map((job) => job.id)).toEqual([
      ...candidates.jobs.slice(0, 20).reverse().map((job) => job.id),
      ...candidates.jobs.slice(20).map((job) => job.id),
    ]);
  });

  it("runs coverage jobs last whatever priority the model gives them", async () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      outdated: { count: 3, names: ["uuid", "form-data", "tough-cookie"] },
      tests: {
        ...HEALTHY.tests,
        coverageGaps: [
          { file: "lib/auth.js", lines: [23], total: 120 },
          { file: "request.js", lines: [74, 101], total: 310 },
        ],
      },
    };
    const candidates = planJobs(vitals);
    expect(candidates.jobs.map((job) => job.concern)).toEqual(["deps", "deps", "deps", "coverage", "coverage"]);

    const ordering = JSON.stringify([
      { id: "J04", kind: "coverage", title: candidates.jobs[3].title, priority: 1 },
      { id: "J05", kind: "coverage", title: candidates.jobs[4].title, priority: 2 },
      { id: "J01", kind: "deps", title: candidates.jobs[0].title, priority: 3 },
      { id: "J02", kind: "deps", title: candidates.jobs[1].title, priority: 4 },
      { id: "J03", kind: "deps", title: candidates.jobs[2].title, priority: 5 },
    ]);
    const result = await planJobsWithAgent({ vitals }, { runAgent: fakeRunner(ordering) });

    expect(result.path).toBe("agent");
    // The model put both coverage jobs first; the plan still runs them last.
    expect(result.plan.jobs.map((job) => job.id)).toEqual(["J01", "J02", "J03", "J04", "J05"]);
    expect(result.plan.jobs.map((job) => job.concern)).toEqual(["deps", "deps", "deps", "coverage", "coverage"]);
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

// -- the model provider from the environment ---------------------------------------

describe("resolveAgentModelConfig", () => {
  it("takes the base URL, model id and key from the environment", () => {
    expect(
      resolveAgentModelConfig({
        NVIDIA_API_KEY: "nvapi-key",
        LAZARUS_AGENT_BASE_URL: "https://example.test/v1",
        LAZARUS_AGENT_MODEL: "acme/model-7",
      }),
    ).toEqual({ baseUrl: "https://example.test/v1", model: "acme/model-7", apiKey: "nvapi-key" });
  });

  it("defaults to NVIDIA's endpoint and the flash model", () => {
    expect(resolveAgentModelConfig({ NVIDIA_API_KEY: "nvapi-key" })).toEqual({
      baseUrl: DEFAULT_AGENT_BASE_URL,
      model: DEFAULT_AGENT_MODEL,
      apiKey: "nvapi-key",
    });
    expect(DEFAULT_AGENT_BASE_URL).toBe("https://integrate.api.nvidia.com/v1");
    expect(DEFAULT_AGENT_MODEL).toBe("z-ai/glm-5.3-flash");
  });

  it("is undefined without a key, and trims blank overrides", () => {
    expect(resolveAgentModelConfig({})).toBeUndefined();
    expect(resolveAgentModelConfig({ NVIDIA_API_KEY: "   " })).toBeUndefined();
    expect(
      resolveAgentModelConfig({ NVIDIA_API_KEY: "k", LAZARUS_AGENT_BASE_URL: "  ", LAZARUS_AGENT_MODEL: "" }),
    ).toEqual({ baseUrl: DEFAULT_AGENT_BASE_URL, model: DEFAULT_AGENT_MODEL, apiKey: "k" });
  });
});

// -- the real Omega runner --------------------------------------------------------

interface CapturedRequest {
  url: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

/** A fetch fake that records the request and answers with one fixed chat completion. */
function recordingFetch(content: string, requests: CapturedRequest[]): typeof fetch {
  return (async (url: unknown, init: RequestInit | undefined) => {
    requests.push({
      url: String(url),
      authorization: new Headers(init?.headers).get("authorization"),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    return new Response(
      JSON.stringify({
        id: "chatcmpl-1",
        object: "chat.completion",
        created: 0,
        model: "test",
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
}

describe("omegaRunner", () => {
  it("loads omega-sdk's runAgent behind the seam type", async () => {
    const runner = await omegaRunner({ NVIDIA_API_KEY: "nvapi-test" });
    expect(typeof runner).toBe("function");
  });

  it("sends the environment's base URL, model id and key to the endpoint", async () => {
    const requests: CapturedRequest[] = [];
    const runner = await omegaRunner(
      {
        NVIDIA_API_KEY: "nvapi-secret",
        LAZARUS_AGENT_BASE_URL: "https://example.test/v1",
        LAZARUS_AGENT_MODEL: "acme/model-7",
      },
      { fetch: recordingFetch(VALID_ORDERING, requests) },
    );

    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: runner });

    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]?.url).toBe("https://example.test/v1/chat/completions");
    expect(requests[0]?.authorization).toBe("Bearer nvapi-secret");
    expect(requests[0]?.body.model).toBe("acme/model-7");
    // The run went through the provider; whatever the runtime answers, the
    // planner records a path and a reason for it.
    expect(["agent", "fallback"]).toContain(result.path);
    expect(result.reason).not.toBe("");
  }, 30000);

  it("defaults the request to NVIDIA's endpoint and model", async () => {
    const requests: CapturedRequest[] = [];
    const runner = await omegaRunner({ NVIDIA_API_KEY: "nvapi-secret" }, { fetch: recordingFetch("[]", requests) });
    // The request the provider sends is the contract; the runtime's turn loop
    // around the fake completion may still end the run, which is fine here.
    await runner(createPlannerAgent({ vitals: SICK }), "order the jobs").catch(() => {});
    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]?.url).toBe(`${DEFAULT_AGENT_BASE_URL}/chat/completions`);
    expect(requests[0]?.body.model).toBe(DEFAULT_AGENT_MODEL);
  }, 30000);

  it("refuses to build a runner without the key", async () => {
    await expect(omegaRunner({})).rejects.toThrow("NVIDIA_API_KEY is not set");
  });

  it("falls back with the provider's reason when the provider fails", async () => {
    const failing: typeof fetch = (async () => new Response("invalid api key", { status: 401 })) as unknown as typeof fetch;
    const runner = await omegaRunner({ NVIDIA_API_KEY: "nvapi-secret" }, { fetch: failing });
    const result = await planJobsWithAgent({ vitals: SICK }, { runAgent: runner });

    expect(result.path).toBe("fallback");
    expect(result.reason).toContain("model runner failed:");
    expect(result.reason).toContain("401");
    expect(result.plan).toEqual(planJobs(SICK));
  });
});

// -- the planner.path event ----------------------------------------------------------

describe("planJobsWithMode logging", () => {
  interface LoggedEvent {
    agent: string;
    event: string;
    detail?: Record<string, unknown>;
  }

  async function eventsOf(logger: JsonlLogger): Promise<LoggedEvent[]> {
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    return jsonl.trim().split("\n").map((line) => JSON.parse(line) as LoggedEvent);
  }

  function openLogger(): JsonlLogger {
    return new JsonlLogger({ runsDir: path.join(tmpDir, "runs") });
  }

  it("logs the model id on the agent path and never the key", async () => {
    const logger = openLogger();
    await planJobsWithMode({
      vitals: SICK,
      env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent" },
      logger,
      plannerRunner: fakeRunner(VALID_ORDERING),
    });
    const events = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    // Two planner.path events: one from orderJobs (filledFromPosition), one from planJobsWithMode (final result)
    expect(events.length).toBeGreaterThanOrEqual(1);
    const finalEvent = events.find((e) => e.detail?.path === "agent" && e.detail?.model === DEFAULT_AGENT_MODEL);
    expect(finalEvent).toBeDefined();
    expect(finalEvent?.detail?.path).toBe("agent");
    expect(finalEvent?.detail?.model).toBe(DEFAULT_AGENT_MODEL);
    expect(JSON.stringify(events)).not.toContain("nvapi-secret");
  });

  it("logs why the agent path was not taken when the key is missing", async () => {
    const logger = openLogger();
    const plan = await planJobsWithMode({ vitals: SICK, env: {}, logger });
    expect(plan).toEqual(planJobs(SICK));
    const events = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    expect(events[0]?.detail?.path).toBe("fallback");
    expect(String(events[0]?.detail?.reason)).toContain("NVIDIA_API_KEY is not set");
    expect(JSON.stringify(events)).not.toContain("nvapi");
  });

  it("falls back with the runner's reason and keeps the key out of the event", async () => {
    const logger = openLogger();
    const runner: OmegaAgentRunner = async () => {
      throw new Error("provider unreachable");
    };
    const plan = await planJobsWithMode({
      vitals: SICK,
      env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent" },
      logger,
      plannerRunner: runner,
    });
    expect(plan).toEqual(planJobs(SICK));
    const events = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    expect(String(events[0]?.detail?.reason)).toContain("provider unreachable");
    expect(JSON.stringify(events)).not.toContain("nvapi-secret");
  });

  it("falls back when PLANNER_MODE=agent but the key is missing", async () => {
    const plan = await planJobsWithMode({ vitals: SICK, env: { PLANNER_MODE: "agent" } });
    expect(plan).toEqual(planJobs(SICK));
  });

  it("logs planner.lessons with the count read and the demoted jobs of the fallback plan", async () => {
    const dir = path.join(tmpDir, "lessons-env");
    await recordLessons(
      [
        { jobId: "J01", kind: "build", stage: "verifier", reasons: ["npm ci exits 1"], nightId: "night-2026-12-18", timestamp: "2026-12-18T21:00:00.000Z" },
        { jobId: "J01", kind: "build", stage: "verifier", reasons: ["npm ci exits 1 again"], nightId: "night-2026-12-19", timestamp: "2026-12-19T21:00:00.000Z" },
      ],
      { stateDir: dir },
    );
    const logger = openLogger();
    await planJobsWithMode({
      vitals: SICK,
      env: { NVIDIA_API_KEY: "nvapi-x", PLANNER_MODE: "agent", LAZARUS_STATE_DIR: dir },
      logger,
      plannerRunner: fakeRunner("not json"),
    });
    // The reply is not valid JSON and no fallback model is set, so the first
    // model is asked once more: one planner.lessons event per agent call.
    const events = (await eventsOf(logger)).filter((event) => event.event === "planner.lessons");
    expect(events).toHaveLength(2);
    expect(events[0]?.detail?.count).toBe(2);
    expect(events[0]?.detail?.demoted).toEqual(["J01", "J02"]);
  });
});

// -- fallback model retry --------------------------------------------------------

describe("planJobsWithMode fallback model retry", () => {
  interface LoggedEvent {
    agent: string;
    event: string;
    detail?: Record<string, unknown>;
  }

  async function eventsOf(logger: JsonlLogger): Promise<LoggedEvent[]> {
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    return jsonl.trim().split("\n").map((line) => JSON.parse(line) as LoggedEvent);
  }

  function openLogger(): JsonlLogger {
    return new JsonlLogger({ runsDir: path.join(tmpDir, "runs") });
  }

  it("retries with fallback model when first runner fails with model runner failed", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const failingRunner: OmegaAgentRunner = async () => {
      throw new Error("Model stream stalled");
    };
    const successRunner: OmegaAgentRunner = fakeRunner(VALID_ORDERING);
    const runnerFor = vi.fn(async (env: NodeJS.ProcessEnv) => {
      runnerForCalls++;
      if (runnerForCalls === 1) {
        return failingRunner;
      }
      expect(env.LAZARUS_AGENT_MODEL).toBe("fallback/model");
      return successRunner;
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
        logger,
      },
      { runnerFor },
    );

    expect(plan).not.toEqual(planJobs(SICK)); // agent plan, not fallback
    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerForCalls).toBe(2);

    const events = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(events).toHaveLength(1);
    expect(events[0]?.detail).toEqual({ from: DEFAULT_AGENT_MODEL, to: "fallback/model", reason: "model runner failed: Model stream stalled" });

    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "agent");
    expect(finalPathEvent).toBeDefined();
    expect(finalPathEvent?.detail?.model).toBe("fallback/model");
  });

  it("does not retry when LAZARUS_AGENT_FALLBACK_MODEL is unset", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const failingRunner: OmegaAgentRunner = async () => {
      throw new Error("Model stream stalled");
    };
    const runnerFor = vi.fn(async () => {
      runnerForCalls++;
      return failingRunner;
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent" },
        logger,
      },
      { runnerFor },
    );

    expect(plan).toEqual(planJobs(SICK)); // fallback plan
    expect(runnerForCalls).toBe(1);

    const events = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(events).toHaveLength(0);

    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "fallback");
    expect(finalPathEvent).toBeDefined();
    expect(finalPathEvent?.detail?.model).toBe(DEFAULT_AGENT_MODEL);
  });

  it("keeps the first result when both runners fail", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const failingRunner1: OmegaAgentRunner = async () => {
      throw new Error("Model stream stalled");
    };
    const failingRunner2: OmegaAgentRunner = async () => {
      throw new Error("Also failed");
    };
    const runnerFor = vi.fn(async (env: NodeJS.ProcessEnv) => {
      runnerForCalls++;
      if (runnerForCalls === 1) {
        return failingRunner1;
      }
      expect(env.LAZARUS_AGENT_MODEL).toBe("fallback/model");
      return failingRunner2;
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
        logger,
      },
      { runnerFor },
    );

    expect(plan).toEqual(planJobs(SICK)); // fallback plan
    expect(runnerForCalls).toBe(2);

    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents).toHaveLength(1);

    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "fallback");
    expect(finalPathEvent).toBeDefined();
    expect(finalPathEvent?.detail?.model).toBe(DEFAULT_AGENT_MODEL); // first model, since retry didn't succeed
  });

  it("does not call runnerFor when the first try succeeds", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const runnerFor = vi.fn(async () => {
      runnerForCalls++;
      return fakeRunner(VALID_ORDERING);
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
        logger,
      },
      { runnerFor },
    );

    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerForCalls).toBe(1);

    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents).toHaveLength(0);

    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "agent");
    expect(finalPathEvent).toBeDefined();
    expect(finalPathEvent?.detail?.model).toBe(DEFAULT_AGENT_MODEL);
  });

  it("does not retry in deterministic mode", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const runnerFor = vi.fn(async () => {
      runnerForCalls++;
      return fakeRunner(VALID_ORDERING);
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { PLANNER_MODE: "deterministic", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
        logger,
      },
      { runnerFor },
    );

    expect(plan).toEqual(planJobs(SICK));
    expect(runnerForCalls).toBe(0);

    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents).toHaveLength(0);
  });

  it("does not retry when fallback model equals first model", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const failingRunner: OmegaAgentRunner = async () => {
      throw new Error("Model stream stalled");
    };
    const runnerFor = vi.fn(async () => {
      runnerForCalls++;
      return failingRunner;
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: DEFAULT_AGENT_MODEL },
        logger,
      },
      { runnerFor },
    );

    expect(plan).toEqual(planJobs(SICK));
    expect(runnerForCalls).toBe(1);

    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents).toHaveLength(0);
  });

  it("asks the fallback model after an invalid JSON reply and accepts its plan", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const runnerFor = vi.fn(async (env: NodeJS.ProcessEnv) => {
      runnerForCalls++;
      if (runnerForCalls === 1) {
        return fakeRunner("not json at all");
      }
      expect(env.LAZARUS_AGENT_MODEL).toBe("fallback/model");
      return fakeRunner(VALID_ORDERING);
    });

    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
        logger,
      },
      { runnerFor },
    );

    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerForCalls).toBe(2);
    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents).toHaveLength(1);
    expect(retryEvents[0]?.detail).toEqual({
      from: DEFAULT_AGENT_MODEL,
      to: "fallback/model",
      reason: "model output was not valid JSON: not json at all",
    });
    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "agent");
    expect(finalPathEvent?.detail?.model).toBe("fallback/model");
  });

  it("asks the fallback model after a reply that is not a JSON array", async () => {
    let runnerForCalls = 0;
    const factory = vi.fn(async (env: NodeJS.ProcessEnv) => {
      runnerForCalls++;
      return runnerForCalls === 1 ? fakeRunner('{"jobs": []}') : fakeRunner(VALID_ORDERING);
    });
    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
      },
      { runnerFor: factory },
    );
    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerForCalls).toBe(2);
  });

  it("asks the fallback model after a reply with no valid job", async () => {
    let runnerForCalls = 0;
    const factory = vi.fn(async () => {
      runnerForCalls++;
      return runnerForCalls === 1 ? fakeRunner("[]") : fakeRunner(VALID_ORDERING);
    });
    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
      },
      { runnerFor: factory },
    );
    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerForCalls).toBe(2);
  });

  it("asks the first model again when no fallback model is set and the reply is invalid JSON", async () => {
    const logger = openLogger();
    let runnerCalls = 0;
    const runner: OmegaAgentRunner = vi.fn(async () => {
      runnerCalls++;
      return runnerCalls === 1 ? { content: "not json at all" } : { content: VALID_ORDERING };
    });
    const plan = await planJobsWithMode({
      vitals: SICK,
      env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent" },
      logger,
      plannerRunner: runner,
    });
    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerCalls).toBe(2);
    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents[0]?.detail).toEqual({
      from: DEFAULT_AGENT_MODEL,
      to: DEFAULT_AGENT_MODEL,
      reason: "model output was not valid JSON: not json at all",
    });
    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "agent");
    expect(finalPathEvent?.detail?.model).toBe(DEFAULT_AGENT_MODEL);
  });

  it("asks the first model again when the fallback model equals the first model", async () => {
    let runnerCalls = 0;
    const runner: OmegaAgentRunner = vi.fn(async () => {
      runnerCalls++;
      return runnerCalls === 1 ? { content: "[]" } : { content: VALID_ORDERING };
    });
    const plan = await planJobsWithMode({
      vitals: SICK,
      env: {
        NVIDIA_API_KEY: "nvapi-secret",
        PLANNER_MODE: "agent",
        LAZARUS_AGENT_FALLBACK_MODEL: DEFAULT_AGENT_MODEL,
      },
      plannerRunner: runner,
    });
    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerCalls).toBe(2);
  });

  it("asks the first model again through runnerFor when no runner was injected", async () => {
    let runnerForCalls = 0;
    const factory = vi.fn(async (env: NodeJS.ProcessEnv) => {
      runnerForCalls++;
      if (runnerForCalls > 1) {
        expect(env.LAZARUS_AGENT_MODEL).toBe(DEFAULT_AGENT_MODEL);
      }
      return runnerForCalls === 1 ? fakeRunner("not json") : fakeRunner(VALID_ORDERING);
    });
    const plan = await planJobsWithMode(
      { vitals: SICK, env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent" } },
      { runnerFor: factory },
    );
    expect(plan.jobs.map((job) => job.id)).toEqual(["J02", "J01"]);
    expect(runnerForCalls).toBe(2);
  });

  it("keeps the first fallback plan when the retry also answers invalid JSON", async () => {
    const logger = openLogger();
    let runnerForCalls = 0;
    const factory = vi.fn(async () => {
      runnerForCalls++;
      return fakeRunner("still not json");
    });
    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
        logger,
      },
      { runnerFor: factory },
    );
    expect(plan).toEqual(planJobs(SICK));
    expect(runnerForCalls).toBe(2);
    const retryEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.retry");
    expect(retryEvents).toHaveLength(1);
    const pathEvents = (await eventsOf(logger)).filter((event) => event.event === "planner.path");
    const finalPathEvent = pathEvents.find((e) => e.detail?.path === "fallback");
    expect(finalPathEvent?.detail?.model).toBe(DEFAULT_AGENT_MODEL);
  });

  it("keeps the first fallback plan when the retry runner cannot be built", async () => {
    let runnerForCalls = 0;
    const factory = vi.fn(async () => {
      runnerForCalls++;
      if (runnerForCalls === 1) {
        return fakeRunner("not json");
      }
      throw new Error("no provider for the fallback model");
    });
    const plan = await planJobsWithMode(
      {
        vitals: SICK,
        env: { NVIDIA_API_KEY: "nvapi-secret", PLANNER_MODE: "agent", LAZARUS_AGENT_FALLBACK_MODEL: "fallback/model" },
      },
      { runnerFor: factory },
    );
    expect(plan).toEqual(planJobs(SICK));
    expect(runnerForCalls).toBe(2);
  });
});
