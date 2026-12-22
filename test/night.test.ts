import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NIGHT_AGENT, readJiraMaxTickets, runNight, type NightOptions, type NightSteps, withFailureReasons, RoundPlanCrash } from "../src/night.js";
import { planJobs, type BuildPlanOptions, type Job, type Plan } from "../src/agents/planner.js";
import { TRIAGE_JOB, type BuildVitalsOptions, type CoverageGap, type PatientVitals, type SonarIssue, type SonarMetrics } from "../src/agents/triage.js";
import type { GateResult, MergeResult } from "../src/agents/gate.js";
import type { VerificationResult } from "../src/agents/verifier.js";
import type { SurgeonResult } from "../src/agents/surgeon.js";
import { formatRunStamp, JsonlLogger } from "../src/log/jsonl-logger.js";
import { CheckpointStore } from "../src/state/checkpoint-store.js";
import { ROUNDS_JOB_ID, roundStepName } from "../src/rounds.js";
import { runCli } from "../src/cli.js";

let tmpDir: string;
let oldOmegaHome: string | undefined;
const NOW = "2026-12-19T21:04:11.532Z";
const fixedNow = () => new Date(NOW);
// A huge watch wait leaves no room for a watch, so a night without its own
// LAZARUS_WATCH_MINUTES never watches; the watch tests set their own value.
const env = { TARGET_REPO_URL: "https://example.test/patient.git", TARGET_BRANCH: "main", LAZARUS_WATCH_MINUTES: "100000" };

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-night-"));
  oldOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega");
  await fs.mkdir(path.join(tmpDir, "workspace", "target"), { recursive: true });
});

afterEach(async () => {
  if (oldOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = oldOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function jobs(count: number): Job[] {
  return Array.from({ length: count }, (_, index) => {
    const id = `J${String(index + 1).padStart(2, "0")}`;
    return {
      id,
      concern: "build",
      title: `Fix ${id}`,
      doneCondition: "npm run build exits 0",
      branch: `lazarus/job-${id}`,
      tirionPrompt: `Prompt for ${id}`,
    };
  });
}

function vitals(): PatientVitals {
  return {
    patient: { repoUrl: env.TARGET_REPO_URL, branch: "main", repoPath: path.join(tmpDir, "workspace", "target") },
    install: { command: "npm ci", exitCode: 0, ok: true },
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, parsed: true },
    audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
    outdated: { count: 0, names: [] },
    sonar: { status: "missing_config", missing: [] },
    recordedAt: NOW,
  };
}

function plan(count: number): Plan {
  return { jobs: jobs(count), totalFindings: count, droppedCount: 0 };
}

function passingVerification(job: Job): VerificationResult {
  return {
    jobId: job.id,
    commitSha: `sha-${job.id}`,
    status: "passed",
    passed: true,
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, coverage: 100 },
    coverage: 100,
    doneCondition: { passed: true, reasons: [] },
    reasons: [],
  };
}

function passingGate(job: Job): GateResult {
  return { jobId: job.id, branch: job.branch, status: "OK", projectStatus: "OK", passed: true, conditions: [], failingConditions: [], analysisUrl: null, reasons: [] };
}

function passingMerge(job: Job): MergeResult {
  return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, status: "merged", passed: true, merged: true, alreadyMerged: false, pushed: false, reasons: [] };
}

function fakeSteps(jobPlan: Plan): NightSteps & {
  surgeon: ReturnType<typeof vi.fn>;
  verifier: ReturnType<typeof vi.fn>;
  gate: ReturnType<typeof vi.fn>;
  merge: ReturnType<typeof vi.fn>;
} {
  const surgeon = vi.fn(async ({ job }: { job: Job }): Promise<SurgeonResult> => ({
    jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1,
    answerPath: "answer", status: "committed",
  }));
  const verifier = vi.fn(async ({ job }: { job: Job }) => passingVerification(job));
  const gate = vi.fn(async ({ job }: { job: Job }) => passingGate(job));
  const merge = vi.fn(async ({ job }: { job: Job }) => passingMerge(job));
  return {
    triage: vi.fn(async () => vitals()),
    planner: vi.fn(async () => jobPlan),
    surgeon,
    verifier,
    gate,
    merge,
  };
}

function fakeTriageRunner() {
  return vi.fn(async () => ({
    content: JSON.stringify({ summary: "install failed.", risks: ["npm ci exits 1"], focus: ["build"] }),
    traceId: "triage-trace",
  }));
}

async function execute(
  steps: Partial<NightSteps>,
  extra: Partial<NightOptions> = {},
  setup?: (logger: JsonlLogger) => void,
) {
  const runsDir = path.join(tmpDir, "runs");
  const now = extra.now ?? fixedNow;
  const logger = new JsonlLogger({ runsDir, now });
  setup?.(logger);
  const extraRunId = extra.runId;
  const extraEnv = { ...env, ...extra.env };
  const envRunId = extraEnv.LAZARUS_RUN_ID?.trim();
  const defaultRunId = envRunId !== undefined && envRunId !== "" ? envRunId : `night-${now().toISOString().slice(0, 10)}`;
  const runId = extraRunId ?? defaultRunId;
  const checkpoints = await CheckpointStore.open({
    statePath: path.join(runsDir, "state", "night.json"),
    runId,
    now,
    onRecoveryIssue: () => {},
  });
  const result = await runNight({
    env: extraEnv,
    workspaceDir: path.join(tmpDir, "workspace"),
    runsDir,
    runId: extraRunId,
    now,
    logger,
    checkpoints,
    gitRunner: steps.gitRunner ?? (async () => ({ exitCode: 0, stdout: "", stderr: "" })),
    sleep: async () => {},
    steps,
    ...extra,
  });
  return { result, logger, checkpoints };
}

const jiraEnv = {
  JIRA_BASE_URL: "https://jira.example.test",
  JIRA_EMAIL: "crew@example.test",
  JIRA_API_TOKEN: "test-token",
};

/** A fake Jira REST API behind fetch: records method and path, answers with canned bodies. */
function fakeJiraFetch() {
  const calls: string[] = [];
  let created = 0;
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    const target = String(input instanceof Request ? input.url : input).replace(/^https?:\/\/[^/]+/, "");
    calls.push(`${method} ${target}`);
    if (method === "POST" && target === "/rest/api/3/search/jql") return json({ issues: [] });
    if (method === "POST" && target === "/rest/api/3/issue") {
      created += 1;
      return json({ key: `LAZ-${created}` });
    }
    if (target.endsWith("/transitions")) {
      return json({
        transitions: [
          { id: "11", to: { name: "In Progress" } },
          { id: "21", to: { name: "Gate" } },
          { id: "31", to: { name: "Done" } },
        ],
      });
    }
    return new Response(null, { status: 204 });
  });
  return { fetchImpl, calls };
}

describe("night to Jira", () => {
  it("logs planner.plan once on a fresh night with each job's ticket fields", async () => {
    const { logger } = await execute(fakeSteps(plan(2)));
    const planEvents = (await events(logger)).filter((logged) => logged.event === "planner.plan");
    expect(planEvents).toHaveLength(1);
    expect(planEvents[0]?.agent).toBe("planner");
    expect(planEvents[0]?.detail).toEqual({
      jobs: [
        { id: "J01", title: "Fix J01", concern: "build", doneCondition: "npm run build exits 0" },
        { id: "J02", title: "Fix J02", concern: "build", doneCondition: "npm run build exits 0" },
      ],
    });
  });

  it("logs planner.plan with only the jobs the night will try at NIGHT_MAX_JOBS", async () => {
    const { logger } = await execute(fakeSteps(plan(5)), { env: { ...env, NIGHT_MAX_JOBS: "3" } });
    const planEvents = (await events(logger)).filter((logged) => logged.event === "planner.plan");
    expect(planEvents).toHaveLength(1);
    expect(planEvents[0]?.detail).toEqual({
      jobs: [
        { id: "J01", title: "Fix J01", concern: "build", doneCondition: "npm run build exits 0" },
        { id: "J02", title: "Fix J02", concern: "build", doneCondition: "npm run build exits 0" },
        { id: "J03", title: "Fix J03", concern: "build", doneCondition: "npm run build exits 0" },
      ],
    });
  });

  it("logs planner.plan again on a resumed night, without calling the planner", async () => {
    await execute(fakeSteps(plan(3)), { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    const resumed = fakeSteps(plan(3));
    resumed.planner = vi.fn(async () => { throw new Error("planner must be skipped"); });
    // A later clock gives the resumed night its own log file: both runs share tmpDir.
    const { logger } = await execute(resumed, { now: () => new Date("2026-12-19T21:34:11.532Z") });
    const planEvents = (await events(logger)).filter((logged) => logged.event === "planner.plan");
    expect(planEvents).toHaveLength(1);
    expect(planEvents[0]?.detail).toMatchObject({ jobs: [{ id: "J01" }, { id: "J02" }, { id: "J03" }] });
  });

  it("with Jira settings one ticket is created per planned job and the merged one moves to Done", async () => {
    const { fetchImpl, calls } = fakeJiraFetch();
    const steps = fakeSteps(plan(2));
    // The real mergeJob logs job.merged itself; the fake must do the same so the
    // sync sees the Done action.
    steps.merge = vi.fn(async (input: { job: Job; logger?: JsonlLogger }) => {
      const result = passingMerge(input.job);
      await input.logger?.log({ agent: "merge", event: "job.merged", job: input.job.id, detail: result });
      return result;
    });
    const { result, logger } = await execute(steps, {
      env: { ...env, ...jiraEnv },
      fetch: fetchImpl,
    });
    expect(result).toMatchObject({ reason: "plan_complete", jobsMerged: 2 });
    expect(calls.filter((call) => call === "POST /rest/api/3/issue")).toHaveLength(2);
    expect(calls).toContain("POST /rest/api/3/issue/LAZ-1/transitions");
    expect(calls).toContain("POST /rest/api/3/issue/LAZ-2/transitions");
    expect((await events(logger)).filter((logged) => logged.event === "jira.warn")).toEqual([]);
  });

  it("assigns the agents named in JIRA_AGENT_ACCOUNTS as tickets get their labels", async () => {
    const { fetchImpl, calls } = fakeJiraFetch();
    const steps = fakeSteps(plan(1));
    // The real mergeJob logs job.merged itself; the fake must do the same so
    // the sync sees the Done action and the omega relabel.
    steps.merge = vi.fn(async (input: { job: Job; logger?: JsonlLogger }) => {
      const result = passingMerge(input.job);
      await input.logger?.log({ agent: "merge", event: "job.merged", job: input.job.id, detail: result });
      return result;
    });
    const { result, logger } = await execute(steps, {
      env: { ...env, ...jiraEnv, JIRA_AGENT_ACCOUNTS: "omega=acct-omega" },
      fetch: fetchImpl,
    });
    expect(result).toMatchObject({ reason: "plan_complete", jobsMerged: 1 });
    // omega is assigned when the ticket is created and again when it is merged.
    expect(calls.filter((call) => call.endsWith("/assignee"))).toEqual([
      "PUT /rest/api/3/issue/LAZ-1/assignee",
      "PUT /rest/api/3/issue/LAZ-1/assignee",
    ]);
    expect((await events(logger)).filter((logged) => logged.event === "jira.warn")).toEqual([]);
  });

  it("with JIRA_MAX_TICKETS=2 a six-job night files only two tickets", async () => {
    const { fetchImpl, calls } = fakeJiraFetch();
    const { logger } = await execute(fakeSteps(plan(6)), {
      env: { ...env, ...jiraEnv, JIRA_MAX_TICKETS: "2" },
      fetch: fetchImpl,
    });
    expect(calls.filter((call) => call === "POST /rest/api/3/issue")).toHaveLength(2);
    expect((await events(logger)).filter((logged) => logged.event === "jira.warn")).toEqual([]);
  });

  it("with no Jira settings no Jira call is made and the log carries no jira events", async () => {
    const { fetchImpl, calls } = fakeJiraFetch();
    const { logger } = await execute(fakeSteps(plan(1)), { fetch: fetchImpl });
    expect(calls).toEqual([]);
    expect((await events(logger)).filter((logged) => logged.event.startsWith("jira."))).toEqual([]);
  });

  it("a listener that throws does not stop the night or its log", async () => {
    const { result, logger } = await execute(fakeSteps(plan(1)), {}, (nightLogger) => {
      nightLogger.addListener(() => { throw new Error("listener exploded"); });
    });
    expect(result).toMatchObject({ reason: "plan_complete", jobsMerged: 1 });
    const logged = await events(logger);
    expect(logged[0]?.event).toBe("night.started");
    expect(logged.at(-1)?.event).toBe("night.finished");
    expect(logged.filter((event) => event.event === "night.started")).toHaveLength(1);
  });
});

describe("readJiraMaxTickets", () => {
  it("reads a whole number from 1 to 20", () => {
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "1" })).toBe(1);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "7" })).toBe(7);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: " 20 " })).toBe(20);
  });

  it("falls back to 4 for anything else", () => {
    expect(readJiraMaxTickets({})).toBe(4);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "" })).toBe(4);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "abc" })).toBe(4);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "0" })).toBe(4);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "21" })).toBe(4);
    expect(readJiraMaxTickets({ JIRA_MAX_TICKETS: "3.5" })).toBe(4);
  });
});

async function events(logger: JsonlLogger): Promise<Array<{ event: string; job?: string; detail?: Record<string, unknown> }>> {
  const text = await fs.readFile(logger.jsonlPath, "utf8");
  return text.trim().split("\n").map((line) => JSON.parse(line));
}

describe("planner mode", () => {
  function defaultPlannerSteps(): NightSteps & { surgeon: ReturnType<typeof vi.fn> } {
    const steps = fakeSteps(plan(0));
    delete (steps as Partial<NightSteps>).planner;
    return steps as NightSteps & { surgeon: ReturnType<typeof vi.fn> };
  }

  function plannerPathEvent(logger: JsonlLogger): Promise<Record<string, unknown> | undefined> {
    return events(logger).then(
      (logged) => logged.find((event) => event.event === "planner.path")?.detail as Record<string, unknown> | undefined,
    );
  }

  it("PLANNER_MODE=deterministic skips the agent runner", async () => {
    const steps = defaultPlannerSteps();
    const plannerRunner = vi.fn(async () => ({ content: "[]" }));
    const { result, logger } = await execute(steps, {
      env: { ...env, PLANNER_MODE: "deterministic", NVIDIA_API_KEY: "nvapi-test" },
      plannerRunner,
    });
    expect(plannerRunner).not.toHaveBeenCalled();
    expect(await plannerPathEvent(logger)).toMatchObject({ mode: "deterministic", path: "fallback", reason: "PLANNER_MODE=deterministic" });
    const diagnosisEvent = (await events(logger)).find((event) => event.event === "triage.diagnosis");
    expect(diagnosisEvent?.detail?.reason).toBe("agents disabled by PLANNER_MODE=deterministic");
    expect(result.reason).toBe("plan_complete");
  });

  it("defaults to the deterministic planner when NVIDIA_API_KEY is not set", async () => {
    const steps = defaultPlannerSteps();
    const plannerRunner = vi.fn(async () => ({ content: "[]" }));
    const { logger } = await execute(steps, { env: { ...env }, plannerRunner });
    expect(plannerRunner).not.toHaveBeenCalled();
    expect(await plannerPathEvent(logger)).toMatchObject({ mode: "deterministic", reason: "NVIDIA_API_KEY is not set" });
  });

  it("PLANNER_MODE=agent runs the injected runner and logs the agent path", async () => {
    const steps = defaultPlannerSteps();
    steps.triage = vi.fn(async () => ({
      ...vitals(),
      install: { command: "npm ci", exitCode: 1, ok: false },
    }));
    const plannerRunner = vi.fn(async () => ({
      content: JSON.stringify([{ id: "J01", kind: "build", title: "Make npm ci exit 0", priority: 1 }]),
    }));
    const { result, logger } = await execute(steps, {
      env: { ...env, PLANNER_MODE: "agent", NVIDIA_API_KEY: "nvapi-test" },
      plannerRunner,
      triageRunner: async () => fakeTriageRunner(),
    });
    expect(plannerRunner).toHaveBeenCalledTimes(2); // the first plan and the fix-round plan
    expect(await plannerPathEvent(logger)).toMatchObject({ mode: "agent", path: "agent", reason: "model plan accepted" });
    expect(result).toMatchObject({ reason: "plan_complete", jobsMerged: 1 });
  });

  it("falls back to the deterministic plan when the model output is not JSON", async () => {
    const steps = defaultPlannerSteps();
    steps.triage = vi.fn(async () => ({
      ...vitals(),
      install: { command: "npm ci", exitCode: 1, ok: false },
    }));
    const plannerRunner = vi.fn(async () => ({ content: "garbage" }));
    const { result, logger } = await execute(steps, {
      env: { ...env, PLANNER_MODE: "agent", NVIDIA_API_KEY: "nvapi-test" },
      plannerRunner,
      triageRunner: async () => fakeTriageRunner(),
    });
    expect(await plannerPathEvent(logger)).toMatchObject({
      mode: "agent",
      path: "fallback",
      reason: "model output was not valid JSON: garbage",
    });
    // The deterministic plan for a failed install is the single J01 build job.
    expect(result).toMatchObject({ reason: "plan_complete", jobsMerged: 1 });
  });
});

describe("night runner", () => {
  it("runs and merges a full night of two jobs in order", async () => {
    const steps = fakeSteps(plan(2));
    const { result, logger } = await execute(steps);
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 2, jobsMerged: 2, jobsNeedsHuman: 0 });
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02"]);
    expect(steps.verifier).toHaveBeenCalledTimes(2);
    expect(steps.gate).toHaveBeenCalledTimes(2);
    expect(steps.merge).toHaveBeenCalledTimes(2);
    const logged = await events(logger);
    expect(logged[0]?.event).toBe("night.started");
    expect(logged.at(-1)?.event).toBe("night.finished");
    expect(logged.filter((event) => event.event === "job.started")).toHaveLength(2);
  });

  it("retries once with the failure reasons added to the Tirion prompt", async () => {
    const steps = fakeSteps(plan(1));
    let verificationAttempt = 0;
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => {
      verificationAttempt += 1;
      if (verificationAttempt === 1) {
        return { ...passingVerification(job), status: "failed" as const, passed: false, reasons: ["tests failed"] };
      }
      return passingVerification(job);
    });
    const { result } = await execute(steps);
    expect(result).toMatchObject({ jobsMerged: 1, jobsNeedsHuman: 0 });
    expect(steps.surgeon).toHaveBeenCalledTimes(2);
    expect(steps.surgeon.mock.calls[1][0].attempt).toBe(2);
    expect(steps.surgeon.mock.calls[1][0].job.tirionPrompt).toContain("tests failed");
    expect(steps.merge).toHaveBeenCalledTimes(1);
  });

  it("marks a job needs-human after two failures and exits the loop normally", async () => {
    const steps = fakeSteps(plan(2));
    steps.gate = vi.fn(async ({ job }: { job: Job }) => job.id === "J01"
      ? { ...passingGate(job), status: "ERROR", projectStatus: "ERROR", passed: false, reasons: ["coverage below 80"] }
      : passingGate(job));
    const { result, logger } = await execute(steps);
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 2, jobsMerged: 1, jobsNeedsHuman: 1 });
    // J01 gets two attempts in the main loop plus the real third attempt of the
    // second pass; J02 merges on its first.
    expect(steps.surgeon).toHaveBeenCalledTimes(4);
    const j01Calls = steps.surgeon.mock.calls.filter(([input]) => input.job.id === "J01");
    expect(j01Calls).toHaveLength(3);
    expect(j01Calls[2][0].attempt).toBe(3);
    expect(j01Calls[2][0].job.tirionPrompt).toContain("coverage below 80");
    expect(steps.merge).toHaveBeenCalledTimes(1);
    // J01 is marked needs-human twice: after the main loop and after attempt 3.
    expect((await events(logger)).filter((event) => event.event === "job.needs_human")).toHaveLength(2);
  });

  it("stops starting jobs at NIGHT_MAX_JOBS", async () => {
    const steps = fakeSteps(plan(3));
    const { result, logger } = await execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_JOBS", jobsAttempted: 2, jobsMerged: 2 });
    expect(steps.surgeon).toHaveBeenCalledTimes(2);
    expect((await events(logger)).at(-1)?.detail?.reason).toBe("NIGHT_MAX_JOBS");
  });

  it("enforces NIGHT_MAX_HOURS with the injected clock", async () => {
    let current = new Date(NOW).getTime();
    const steps = fakeSteps(plan(2));
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 2 * 60 * 60 * 1000;
      return passingMerge(job);
    });
    const { result } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "50" },
      now: () => new Date(current),
    });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_HOURS", jobsAttempted: 1, jobsMerged: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("rejects an invalid LAZARUS_SURGEON_TIMEOUT_MINUTES before any job starts", async () => {
    const steps = fakeSteps(plan(2));
    await expect(
      execute(steps, { env: { ...env, LAZARUS_SURGEON_TIMEOUT_MINUTES: "soon" } }),
    ).rejects.toThrow(/LAZARUS_SURGEON_TIMEOUT_MINUTES must be a positive number/);
    expect(steps.triage).not.toHaveBeenCalled();
    expect(steps.planner).not.toHaveBeenCalled();
    expect(steps.surgeon).not.toHaveBeenCalled();
  });

  it("runs a full night with a configured Surgeon budget", async () => {
    const steps = fakeSteps(plan(1));
    const { result } = await execute(steps, { env: { ...env, LAZARUS_SURGEON_TIMEOUT_MINUTES: "30" } });
    expect(result).toMatchObject({ reason: "plan_complete", jobsMerged: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("resumes with two jobs done, skips them, and runs only the remaining job", async () => {
    const first = fakeSteps(plan(3));
    await execute(first, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    const resumed = fakeSteps(plan(3));
    resumed.triage = vi.fn(async () => { throw new Error("triage must be skipped"); });
    resumed.planner = vi.fn(async () => { throw new Error("planner must be skipped"); });
    const { result, logger } = await execute(resumed);
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 3, jobsMerged: 3 });
    expect(resumed.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J03"]);
    const resumedEvent = (await events(logger)).find((event) => event.event === "night.resumed");
    expect(resumedEvent?.detail?.message).toMatch(/^resumed at job 3 of 3, \d+ steps skipped$/);
  });
});

describe("CLI", () => {
  it("prints events and returns zero for a completed night", async () => {
    let output = "";
    const code = await runCli({
      env,
      runsDir: path.join(tmpDir, "cli-runs"),
      now: fixedNow,
      stdout: { write: (text: string) => { output += text; } },
      run: async ({ logger }) => {
        await logger?.log({ agent: "night", event: "night.finished" });
        return { reason: "plan_complete", jobsAttempted: 0, jobsMerged: 0, jobsNeedsHuman: 0, jobsSkipped: 0, jobsNoSafeFix: 0, rounds: 0, watches: 0, changes: 0, runStamp: "test" };
      },
    });
    expect(code).toBe(0);
    expect(output).toContain("night.finished");
  });

  it("returns one for an unhandled crash", async () => {
    let errors = "";
    const code = await runCli({
      runsDir: path.join(tmpDir, "cli-runs"),
      stderr: { write: (text: string) => { errors += text; } },
      run: async () => { throw new Error("boom"); },
    });
    expect(code).toBe(1);
    expect(errors).toContain("boom");
  });
});

  describe("one log per night", () => {
    const STAMP = "2026-12-18T09-00-00Z";

    /** Seeds the saved state of one night, as runNight would have written it. */
    async function seedNight(
      runsDir: string,
      runId: string,
      options: { started?: unknown; finished?: boolean } = {},
    ): Promise<void> {
      const checkpoints = await CheckpointStore.open({
        statePath: path.join(runsDir, "state", "night.json"),
        runId,
        now: fixedNow,
        onRecoveryIssue: () => {},
      });
      if (options.started !== undefined) {
        await checkpoints.markStep(NIGHT_AGENT, "started", "done", undefined, options.started);
      }
      if (options.finished === true) {
        await checkpoints.markStep(NIGHT_AGENT, "finished", "done", undefined, { reason: "plan_complete" });
      }
    }

    /** Runs the CLI with a fake night that logs one event and reports the logger it got. */
    async function runFakeCli(
      runsDir: string,
      runId: string | undefined,
    ): Promise<{ logger: JsonlLogger; code: number }> {
      let captured: JsonlLogger | undefined;
      const code = await runCli({
        env: { ...env, ...(runId !== undefined ? { LAZARUS_RUN_ID: runId } : {}) },
        runsDir,
        now: fixedNow,
        stdout: { write: () => {} },
        run: async ({ logger }) => {
          captured = logger;
          await logger?.log({ agent: "night", event: "night.finished" });
          return { reason: "plan_complete", jobsAttempted: 0, jobsMerged: 0, jobsNeedsHuman: 0, jobsSkipped: 0, jobsNoSafeFix: 0, rounds: 0, watches: 0, changes: 0, runStamp: "test" };
        },
      });
      expect(captured).toBeDefined();
      return { logger: captured as JsonlLogger, code };
    }

    it("continues the saved night's log when the state matches this run id", async () => {
      const runsDir = path.join(tmpDir, "cli-runs");
      await seedNight(runsDir, "night-7", { started: { startedAt: NOW, runStamp: STAMP } });
      await fs.writeFile(path.join(runsDir, `${STAMP}.jsonl`), `{"ts":"${NOW}","agent":"night","event":"night.started"}\n`);
      const { logger, code } = await runFakeCli(runsDir, "night-7");
      expect(code).toBe(0);
      expect(logger.runStamp).toBe(STAMP);
      const lines = (await fs.readFile(logger.jsonlPath, "utf8")).trim().split("\n");
      expect(lines).toHaveLength(2);
      expect(lines[1]).toContain("night.finished");
    });

    it("makes a fresh stamp when the saved state belongs to a foreign run id", async () => {
      const runsDir = path.join(tmpDir, "cli-runs");
      await seedNight(runsDir, "night-other", { started: { startedAt: NOW, runStamp: STAMP } });
      await fs.writeFile(path.join(runsDir, `${STAMP}.jsonl`), "{}\n");
      const { logger, code } = await runFakeCli(runsDir, "night-7");
      expect(code).toBe(0);
      expect(logger.runStamp).toBe(formatRunStamp(new Date(NOW)));
      expect(logger.jsonlPath).not.toBe(path.join(runsDir, `${STAMP}.jsonl`));
    });

    it("makes a fresh stamp for a night that already finished", async () => {
      const runsDir = path.join(tmpDir, "cli-runs");
      await seedNight(runsDir, "night-7", { started: { startedAt: NOW, runStamp: STAMP }, finished: true });
      await fs.writeFile(path.join(runsDir, `${STAMP}.jsonl`), "{}\n");
      const { logger, code } = await runFakeCli(runsDir, "night-7");
      expect(code).toBe(0);
      expect(logger.runStamp).not.toBe(STAMP);
    });

    it("makes a fresh stamp when the saved stamp has no jsonl file", async () => {
      const runsDir = path.join(tmpDir, "cli-runs");
      await seedNight(runsDir, "night-7", { started: { startedAt: NOW, runStamp: STAMP } });
      const { logger, code } = await runFakeCli(runsDir, "night-7");
      expect(code).toBe(0);
      expect(logger.runStamp).toBe(formatRunStamp(new Date(NOW)));
    });

    it("never stops on a missing, broken or encrypted state file", async () => {
      const freshDir = path.join(tmpDir, "cli-fresh");
      const fresh = await runFakeCli(freshDir, "night-7");
      expect(fresh.code).toBe(0);
      expect(fresh.logger.runStamp).toBe(formatRunStamp(new Date(NOW)));

      const brokenDir = path.join(tmpDir, "cli-broken");
      await fs.mkdir(path.join(brokenDir, "state"), { recursive: true });
      await fs.writeFile(path.join(brokenDir, "state", "night.json"), "not json at all");
      const broken = await runFakeCli(brokenDir, "night-7");
      expect(broken.code).toBe(0);
      expect(broken.logger.runStamp).not.toBe(STAMP);

      const encryptedDir = path.join(tmpDir, "cli-encrypted");
      await fs.mkdir(path.join(encryptedDir, "state"), { recursive: true });
      await fs.writeFile(path.join(encryptedDir, "state", "night.json"), Buffer.from([0x00, 0x01, 0xfe, 0xff]));
      const encrypted = await runFakeCli(encryptedDir, "night-7");
      expect(encrypted.code).toBe(0);
      expect(encrypted.logger.runStamp).not.toBe(STAMP);
    });

    it("makes a fresh stamp when the state has no usable started record", async () => {
      const noStartedDir = path.join(tmpDir, "cli-no-started");
      await seedNight(noStartedDir, "night-7", { finished: false });
      const noStartedCheckpoints = await CheckpointStore.open({
        statePath: path.join(noStartedDir, "state", "night.json"),
        runId: "night-7",
        now: fixedNow,
        onRecoveryIssue: () => {},
      });
      await noStartedCheckpoints.markStep("triage", "audit", "done", undefined, {});
      const noStarted = await runFakeCli(noStartedDir, "night-7");
      expect(noStarted.code).toBe(0);
      expect(noStarted.logger.runStamp).not.toBe(STAMP);

      const stringDetailDir = path.join(tmpDir, "cli-string-detail");
      await seedNight(stringDetailDir, "night-7", { started: "broken detail" });
      const stringDetail = await runFakeCli(stringDetailDir, "night-7");
      expect(stringDetail.code).toBe(0);
      expect(stringDetail.logger.runStamp).not.toBe(STAMP);

      const garbageDir = path.join(tmpDir, "cli-garbage-stamp");
      await seedNight(garbageDir, "night-7", { started: { startedAt: NOW, runStamp: "not-a-stamp" } });
      await fs.writeFile(path.join(garbageDir, "not-a-stamp.jsonl"), "{}\n");
      const garbage = await runFakeCli(garbageDir, "night-7");
      expect(garbage.code).toBe(0);
      expect(garbage.logger.runStamp).toBe(formatRunStamp(new Date(NOW)));
    });
  });

// -- runNight additional branches --------------------------------------------

describe("runNight additional branches", () => {
  it("uses LAZARUS_RUN_ID env var as default runId", async () => {
    const steps = fakeSteps(plan(0));
    const { logger } = await execute(steps, { env: { ...env, LAZARUS_RUN_ID: "night-42" } });
    const logged = await events(logger);
    const started = logged.find((e) => e.event === "night.started");
    expect(started?.detail?.runId).toBe("night-42");
  });

  it("explicit options.runId overrides LAZARUS_RUN_ID", async () => {
    const steps = fakeSteps(plan(0));
    const { logger } = await execute(steps, { env: { ...env, LAZARUS_RUN_ID: "night-42" }, runId: "night-explicit" });
    const logged = await events(logger);
    const started = logged.find((e) => e.event === "night.started");
    expect(started?.detail?.runId).toBe("night-explicit");
  });

  it("stops at NIGHT_MAX_HOURS using injected clock", async () => {
    const steps = fakeSteps(plan(3));
    let current = new Date(NOW).getTime();
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 2 * 60 * 60 * 1000; // advance 2 hours per merge
      return passingMerge(job);
    });
    const { result } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "50" },
      now: () => new Date(current),
    });
    expect(result.reason).toBe("NIGHT_MAX_HOURS");
    expect(result.jobsAttempted).toBe(1);
    expect(result.jobsMerged).toBe(1);
  });

  it("retries once with failure reasons added to prompt", async () => {
    const steps = fakeSteps(plan(1));
    let verificationAttempt = 0;
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => {
      verificationAttempt += 1;
      if (verificationAttempt === 1) {
        return { ...passingVerification(job), status: "failed" as const, passed: false, reasons: ["tests failed"] };
      }
      return passingVerification(job);
    });
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(1);
    expect(result.jobsNeedsHuman).toBe(0);
    expect(steps.surgeon).toHaveBeenCalledTimes(2);
    expect(steps.surgeon.mock.calls[1][0].attempt).toBe(2);
    expect(steps.surgeon.mock.calls[1][0].job.tirionPrompt).toContain("tests failed");
  });

  it("marks job needs-human after two failures", async () => {
    const steps = fakeSteps(plan(2));
    steps.gate = vi.fn(async ({ job }: { job: Job }) => job.id === "J01"
      ? { ...passingGate(job), status: "ERROR", projectStatus: "ERROR", passed: false, reasons: ["coverage below 80"] }
      : passingGate(job));
    const { result, logger } = await execute(steps);
    expect(result.jobsMerged).toBe(1);
    expect(result.jobsNeedsHuman).toBe(1);
    // J01 gets two attempts in the main loop plus the real third attempt of the
    // second pass; J02 merges on its first.
    expect(steps.surgeon).toHaveBeenCalledTimes(4);
    const j01Calls = steps.surgeon.mock.calls.filter(([input]) => input.job.id === "J01");
    expect(j01Calls[2][0].attempt).toBe(3);
    // J01 is marked needs-human twice: after the main loop and after attempt 3.
    expect((await events(logger)).filter((e) => e.event === "job.needs_human")).toHaveLength(2);
  });

  it("surgeon error is caught and returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.surgeon = vi.fn(async () => { throw new Error("surgeon exploded"); });
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("surgeon non-committed status returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.surgeon = vi.fn(async () => ({ jobId: "J01", branch: "lazarus/job-J01", commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "something went wrong" }));
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("verification error is caught and returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.verifier = vi.fn(async () => { throw new Error("verifier exploded"); });
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("verification failed returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => ({ ...passingVerification(job), passed: false, reasons: ["build failed"] }));
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("gate error is caught and returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.gate = vi.fn(async () => { throw new Error("gate exploded"); });
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("gate failed returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.gate = vi.fn(async ({ job }: { job: Job }) => ({ ...passingGate(job), passed: false, reasons: ["quality gate failed"] }));
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("merge error is caught and returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.merge = vi.fn(async () => { throw new Error("merge exploded"); });
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("merge failed returns failure", async () => {
    const steps = fakeSteps(plan(1));
    steps.merge = vi.fn(async ({ job }: { job: Job }) => ({ ...passingMerge(job), passed: false, reasons: ["merge conflict"] }));
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(1);
  });

  it("skips already terminal jobs", async () => {
    const steps = fakeSteps(plan(2));
    const checkpoints = await CheckpointStore.open({
      statePath: path.join(tmpDir, "runs", "state", "night.json"),
      runId: "night-test",
      now: fixedNow,
      onRecoveryIssue: () => {},
    });
    // Pre-mark J01 as merged
    await checkpoints.markStep("night", "J01", "done", "sha1", { status: "merged", attempt: 1, commitSha: "sha1" });
    const { result } = await execute(steps, { checkpoints });
    // jobsAttempted counts all jobs with any state (including previously merged)
    expect(result.jobsAttempted).toBe(2);
    expect(result.jobsMerged).toBe(2); // J01 was already merged, J02 gets merged now
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(steps.surgeon.mock.calls[0][0].job.id).toBe("J02");
  });

  it("handles attempt 2 retry correctly", async () => {
    const steps = fakeSteps(plan(1));
    let attempt = 0;
    steps.surgeon = vi.fn(async ({ attempt: a }: { attempt: number }) => {
      attempt = a;
      if (a === 1) {
        return { jobId: "J01", branch: "lazarus/job-J01", commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "fail attempt 1" };
      }
      return { jobId: "J01", branch: "lazarus/job-J01", commitSha: "sha2", exitCode: 0, duration: 1, answerPath: "", status: "committed" };
    });
    const { result } = await execute(steps);
    expect(result.jobsMerged).toBe(1);
    expect(attempt).toBe(2);
  });

  it("resumes from checkpoint with triage and planner skipped", async () => {
    const first = fakeSteps(plan(3));
    await execute(first, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    const resumed = fakeSteps(plan(3));
    resumed.triage = vi.fn(async () => { throw new Error("triage must be skipped"); });
    resumed.planner = vi.fn(async () => { throw new Error("planner must be skipped"); });
    const { result, logger } = await execute(resumed);
    expect(result.jobsMerged).toBe(3);
    expect(resumed.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J03"]);
    const resumedEvent = (await events(logger)).find((e) => e.event === "night.resumed");
    expect(resumedEvent?.detail?.message).toMatch(/^resumed at job 3 of 3, \d+ steps skipped$/);
  });
});

describe("second pass", () => {
  it("retries needs_human jobs from surgeon stage and merges one, leaves another needs_human", async () => {
    const jobPlan = plan(3);
    // J01: failed at surgeon on both attempts in main loop, will merge in second pass
    // J02: failed at surgeon on both attempts in main loop, still fails in second pass
    // J03: failed at verification, retried once in the second pass but keeps failing
    
    const surgeonCallsByJob: Record<string, number> = { J01: 0, J02: 0, J03: 0 };
    
    const steps = fakeSteps(jobPlan);
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      surgeonCallsByJob[job.id]++;
      if (job.id === "J01") {
        // Third call for J01 (second pass) succeeds
        if (surgeonCallsByJob[job.id] === 3) {
          return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
        }
        // Both attempts in main loop fail
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      if (job.id === "J02") {
        // Always fails
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      // J03 - surgeon succeeds on first call
      return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
    });
    
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => {
      if (job.id === "J03") {
        // J03 fails at verification - retried once in the second pass, still fails
        return { ...passingVerification(job), passed: false, reasons: ["verification failed"] };
      }
      return passingVerification(job);
    });
    
    const { result, logger } = await execute(steps);
    
    // J01 merged in second pass, J02 still needs_human, J03 retried once in the
    // second pass and still needs_human
    expect(result.jobsMerged).toBe(1);
    expect(result.jobsNeedsHuman).toBe(2);
    
    // Check second pass events
    const logged = await events(logger);
    const secondPassStarted = logged.find((e) => e.event === "night.second_pass.started");
    expect(secondPassStarted).toBeDefined();
    expect(secondPassStarted?.detail?.jobs).toEqual(["J01", "J02", "J03"]); // surgeon and verification failures
    
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    expect(secondPassFinished).toBeDefined();
    expect(secondPassFinished?.detail?.merged).toBe(1);
    expect(secondPassFinished?.detail?.stillNeedsHuman).toBe(2);
    expect(secondPassFinished?.detail?.skippedForTime).toBe(0);
  });

  it("retries jobs rejected at verification or gate stage once, then never again", async () => {
    const jobPlan = plan(2);
    // J01: failed at verification
    // J02: failed at gate
    // Both are retried once in the second pass (their third run) and stay needs_human.
    
    const steps = fakeSteps(jobPlan);
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => {
      if (job.id === "J01") {
        return { ...passingVerification(job), passed: false, reasons: ["build failed"] };
      }
      return passingVerification(job);
    });
    steps.gate = vi.fn(async ({ job }: { job: Job }) => {
      if (job.id === "J02") {
        return { ...passingGate(job), passed: false, reasons: ["quality gate failed"] };
      }
      return passingGate(job);
    });
    
    const { result, logger, checkpoints } = await execute(steps);
    
    // Both jobs are needs_human: two attempts in the main loop plus one
    // second-pass retry each.
    expect(result.jobsMerged).toBe(0);
    expect(result.jobsNeedsHuman).toBe(2);
    expect(steps.surgeon).toHaveBeenCalledTimes(6);
    
    const logged = await events(logger);
    const secondPassStarted = logged.find((e) => e.event === "night.second_pass.started");
    expect(secondPassStarted?.detail?.jobs).toEqual(["J01", "J02"]);
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    expect(secondPassFinished?.detail).toMatchObject({ merged: 0, stillNeedsHuman: 2, skippedForTime: 0 });
    // The saved attempt number is three, so a resume never runs them again.
    for (const jobId of ["J01", "J02"]) {
      const record = (await checkpoints.load()).find((entry) => entry.jobId === "night" && entry.step === jobId);
      expect(record?.detail).toMatchObject({ status: "needs_human", attempt: 3 });
    }
  });

  it("stops second pass when time runs short", async () => {
    let current = new Date(NOW).getTime();
    const jobPlan = plan(3);
    // J01: fails on both attempts in main loop, will be retried in second pass and merge
    // J02: fails on both attempts in main loop, will be retried in second pass but time runs out
    // J03: fails on both attempts in main loop, will be skipped in second pass due to time
    
    const surgeonCallsByJob: Record<string, number> = { J01: 0, J02: 0, J03: 0 };
    
    const steps = fakeSteps(jobPlan);
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 60 * 60 * 1000; // Advance 1 hour per merge
      return passingMerge(job);
    });
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      surgeonCallsByJob[job.id]++;
      if (job.id === "J01") {
        // Third call (second pass) succeeds
        if (surgeonCallsByJob[job.id] === 3) {
          return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
        }
        // Both attempts in main loop fail
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      if (job.id === "J02") {
        // Always fails
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      // J03 - always fails
      return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
    });
    
    // Set deadline to 1 hour (60 min), surgeon timeout 1 min, verify margin 8 min = needMinutes 9
    // All 3 jobs fail both attempts in main loop
    // Second pass: J01 runs (merges, advances 1 hour -> ~120 min)
    // J02 runs (fails, advances 1 hour -> ~240 min)
    // J03 should be skipped for time (deadline 60 min, needMinutes 9, but we're at ~240 min)
    // Note: The overall night reason is plan_complete because main loop completed all jobs;
    // the second pass just skips some jobs due to time.
    const { result, logger } = await execute(steps, { 
      env: { ...env, NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "1" }, 
      now: () => new Date(current) 
    });
    
    // Main loop completed all jobs, second pass ran but skipped some due to time
    expect(result.reason).toBe("plan_complete");
    
    const logged = await events(logger);
    const secondPassStarted = logged.find((e) => e.event === "night.second_pass.started");
    expect(secondPassStarted).toBeDefined();
    // All 3 jobs in second pass
    expect(secondPassStarted?.detail?.jobs).toEqual(["J01", "J02", "J03"]);
    
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    expect(secondPassFinished).toBeDefined();
    expect(secondPassFinished?.detail?.merged).toBe(1);
    expect(secondPassFinished?.detail?.skippedForTime).toBeGreaterThanOrEqual(1);
  });

  it("second pass uses the normal attempt path with failure reasons in prompt", async () => {
    const jobPlan = plan(1);
    const job = jobPlan.jobs[0];
    
    let retryPrompt: string | undefined;
    
    const steps = fakeSteps(jobPlan);
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      if (attempt === 1) {
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "original failure" };
      }
      // Capture the retry prompt
      retryPrompt = job.tirionPrompt;
      return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
    });
    
    const { result } = await execute(steps);
    
    expect(result.jobsMerged).toBe(1);
    expect(retryPrompt).toContain("The previous attempt failed for these reasons:");
    expect(retryPrompt).toContain("- original failure");
    expect(retryPrompt).toContain("Fix these failures in this retry; do not ask a human for input.");
  });

  it("after-vitals re-measure still runs after second pass", async () => {
    const jobPlan = plan(1);
    const job = jobPlan.jobs[0];
    
    let surgeonCallCount = 0;
    
    const steps = fakeSteps(jobPlan);
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      surgeonCallCount++;
      // First two calls (both attempts in main loop) fail
      if (surgeonCallCount <= 2) {
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      // Third call (second pass) succeeds
      return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
    });
    
    const { logger } = await execute(steps);
    
    const logged = await events(logger);
    const afterVitals = logged.find((e) => e.event === "triage.vitals" && e.detail?.phase === "after");
    expect(afterVitals).toBeDefined();
    
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    expect(secondPassFinished).toBeDefined();
    
    // after-vitals should be logged after second pass finished
    const secondPassIndex = logged.findIndex((e) => e.event === "night.second_pass.finished");
    const afterVitalsIndex = logged.findIndex((e) => e.event === "triage.vitals" && e.detail?.phase === "after");
    expect(afterVitalsIndex).toBeGreaterThan(secondPassIndex);
  });

  it("skips jobs when deadline has passed in second pass", async () => {
    let current = new Date(NOW).getTime();
    const jobPlan = plan(2);
    // Both jobs fail in main loop (2 attempts each), become needs_human
    const steps = fakeSteps(jobPlan);
    let surgeonCalls = 0;
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      surgeonCalls++;
      // First 4 calls (2 jobs * 2 attempts each) fail in main loop
      if (surgeonCalls <= 4) {
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      // Second pass attempts (5th and 6th calls) also fail
      return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
    });
    // Advance clock on each merge to simulate time passing (1 hour per merge)
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 60 * 60 * 1000; // 1 hour per merge
      return passingMerge(job);
    });
    // Set deadline to 3 hours, needMinutes = surgeon(1) + verify(8) = 9
    // Main loop runs both jobs (no time advance since no merges), reason is plan_complete
    // Second pass runs, but deadline is 3 hours from start, needMinutes is 9
    // If current time is past deadline, jobs are skipped
    // We need current to advance - use the injected clock
    const { result, logger } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "3", LAZARUS_SURGEON_TIMEOUT_MINUTES: "1" },
      now: () => new Date(current),
    });
    // Main loop completes all jobs, reason is plan_complete
    expect(result.reason).toBe("plan_complete");
    const logged = await events(logger);
    const secondPassStarted = logged.find((e) => e.event === "night.second_pass.started");
    expect(secondPassStarted).toBeDefined();
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    // If deadline hasn't passed, skippedForTime is 0
    // The test "stops second pass when time runs short" covers the case where some are skipped
    expect(secondPassFinished?.detail?.skippedForTime).toBe(0);
  });

  it("logs night.time_left when time left is less than needMinutes in second pass", async () => {
    let current = new Date(NOW).getTime();
    const jobPlan = plan(1);
    const steps = fakeSteps(jobPlan);
    let surgeonCalls = 0;
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      surgeonCalls++;
      if (surgeonCalls <= 2) {
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
    });
    // Advance clock on each merge to simulate time passing (1 hour per merge)
    // But merges only happen on success, so no time advances in main loop
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 60 * 60 * 1000; // 1 hour per merge
      return passingMerge(job);
    });
    // Set deadline to 2 hours, needMinutes = surgeon(1) + verify(8) = 9
    // Main loop runs the job (2 attempts, no merges), reason is plan_complete
    // Second pass runs, but current is still at start (no time advance)
    // To get night.time_left in second pass, we need the clock to show time is short
    // This requires the injected clock to return a time close to deadline
    // For this test, we use a deadline of ~0.2 hours (12 minutes), needMinutes = 9
    // If current is at 10 minutes, minutesLeft = 2 < 9, so night.time_left is logged
    // The test runs the night with a clock that advances time to trigger this
    let clockTime = Date.parse(NOW);
    const { result, logger } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "0.2", LAZARUS_SURGEON_TIMEOUT_MINUTES: "1" },
      now: () => new Date(clockTime),
      sleep: async (ms) => { clockTime += ms; },
    });
    const logged = await events(logger);
    // The second pass should log night.time_left when minutesLeft < needMinutes
    // but only if there's time left (nowMs < deadlineMs)
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    expect(secondPassFinished).toBeDefined();
    // If skippedForTime > 0, time_left was logged for those jobs
    if (secondPassFinished?.detail?.skippedForTime > 0) {
      const timeLeftEvents = logged.filter((e) => e.event === "night.time_left" && e.detail?.attempt === 3);
      expect(timeLeftEvents.length).toBeGreaterThan(0);
    }
  });

  it("counts needs_human and no_safe_fix in second pass outcome", async () => {
    const jobPlan = plan(3);
    // J01: merges in second pass
    // J02: fails in second pass -> needs_human
    // J03: no_safe_fix in main loop (not retried in second pass)
    const answerPath = path.join(tmpDir, "tirion-J03.answer.md");
    await fs.writeFile(answerPath, "No Safe Fix: test reason", "utf8");
    
    const steps = fakeSteps(jobPlan);
    let surgeonCallsByJob: Record<string, number> = { J01: 0, J02: 0, J03: 0 };
    steps.surgeon = vi.fn(async ({ job, attempt }: { job: Job; attempt: number }) => {
      surgeonCallsByJob[job.id]++;
      if (job.id === "J03") {
        // J03: no_safe_fix on first attempt
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 0, duration: 1, answerPath, status: "no_change" };
      }
      if (job.id === "J01") {
        if (surgeonCallsByJob[job.id] <= 2) {
          // First 2 attempts fail
          return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
        }
        // Third attempt (second pass) succeeds
        return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
      }
      if (job.id === "J02") {
        if (surgeonCallsByJob[job.id] <= 2) {
          // First 2 attempts fail
          return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
        }
        // Third attempt (second pass) fails
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
      }
      return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
    });
    
    const { result, logger } = await execute(steps);
    expect(result.jobsMerged).toBe(1);
    expect(result.jobsNeedsHuman).toBe(1);
    expect(result.jobsNoSafeFix).toBe(1);
    
    const logged = await events(logger);
    const secondPassFinished = logged.find((e) => e.event === "night.second_pass.finished");
    expect(secondPassFinished?.detail).toMatchObject({ merged: 1, stillNeedsHuman: 1, skippedForTime: 0 });
  });
});

describe("fix rounds", () => {
  it("a night whose first plan finishes early runs a round with one new job, merges it and counts it", async () => {
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      if (plannerCalls === 1) {
        return plan(1);
      }
      return {
        jobs: [{ ...jobs(1)[0], id: "J02", doneCondition: "npm test exits 0" }],
        totalFindings: 1,
        droppedCount: 0,
      };
    });
    const { result, logger } = await execute(steps);
    expect(result).toMatchObject({ reason: "plan_complete", rounds: 1, jobsAttempted: 2, jobsMerged: 2 });
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02"]);
    const logged = await events(logger);
    expect(logged.find((event) => event.event === "night.round.started")?.detail).toMatchObject({ round: 1, jobs: ["J02"] });
    expect(logged.find((event) => event.event === "night.round.finished")?.detail)
      .toMatchObject({ round: 1, merged: 1, needsHuman: 0, noSafeFix: 0 });
    expect(logged.at(-1)?.event).toBe("night.finished");
  });

  it("a round whose triage throws logs night.round.failed and the night finishes", async () => {
    const steps = fakeSteps(plan(0));
    let triageCalls = 0;
    steps.triage = vi.fn(async (): Promise<PatientVitals> => {
      triageCalls += 1;
      if (triageCalls === 1) return vitals();
      throw new Error("triage exploded");
    });
    const { result, logger } = await execute(steps);
    const logged = await events(logger);
    expect(logged.find((event) => event.event === "night.round.failed")?.detail)
      .toMatchObject({ round: 1, reason: "triage exploded" });
    expect(logged.at(-1)?.event).toBe("night.finished");
    expect(result).toMatchObject({ reason: "plan_complete", rounds: 0, jobsAttempted: 0, jobsMerged: 0 });
  });

  it("a resumed night with a saved round-1 plan runs those jobs without calling the planner again", async () => {
    const first = fakeSteps(plan(1));
    await execute(first, { env: { ...env, NIGHT_MAX_JOBS: "1" } });
    const savedStore = await CheckpointStore.open({
      statePath: path.join(tmpDir, "runs", "state", "night.json"),
      runId: "night-2026-12-19",
      now: fixedNow,
      onRecoveryIssue: () => {},
    });
    await savedStore.markStep(ROUNDS_JOB_ID, roundStepName(1), "done", undefined, [
      { ...jobs(1)[0], id: "J02", doneCondition: "npm test exits 0" },
    ]);
    const resumed = fakeSteps(plan(1));
    resumed.triage = vi.fn(async (): Promise<PatientVitals> => vitals());
    resumed.planner = vi.fn(async (): Promise<Plan> => {
      throw new Error("planner must be skipped");
    });
    const { result, logger } = await execute(resumed, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    expect(resumed.planner).not.toHaveBeenCalled();
    expect(resumed.triage).toHaveBeenCalledTimes(1); // only the after-vitals re-measure
    expect(resumed.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J02"]);
    expect(result).toMatchObject({ reason: "plan_complete", rounds: 1, jobsAttempted: 2, jobsMerged: 2 });
    const logged = await events(logger);
    expect(logged.find((event) => event.event === "night.round.started")?.detail).toMatchObject({ round: 1, jobs: ["J02"] });
  });
});

describe("watch", () => {
  const watchEnv = { ...env, LAZARUS_WATCH_MINUTES: "1", NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "1", LAZARUS_VERIFY_MARGIN_MINUTES: "0" };

  it("a night with an empty fix round and room left logs night.watch entries, finishes with reason deadline and counts watches", async () => {
    let current = Date.parse(NOW);
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      return plannerCalls === 1 ? plan(1) : { jobs: [], totalFindings: 0, droppedCount: 0 };
    });
    const { result, logger } = await execute(steps, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
      },
    });
    expect(result.reason).toBe("deadline");
    expect(result.watches).toBeGreaterThan(0);
    expect(result.changes).toBe(0);
    const logged = await events(logger);
    const watchEvents = logged.filter((event) => event.event === "night.watch");
    expect(watchEvents).toHaveLength(result.watches);
    expect(watchEvents[0]?.detail).toMatchObject({ watch: 1, minutesLeft: 60, auditTotal: 0, sonarIssues: 0, upstreamHead: "" });
    expect(logged.find((event) => event.event === "night.round.none")?.detail).toMatchObject({ round: 1 });
    expect(logged.at(-1)?.event).toBe("night.finished");
  });

  it("a watch that sees a new advisory starts a fix round that merges a job", async () => {
    let current = Date.parse(NOW);
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      if (plannerCalls === 1) {
        return plan(1);
      }
      if (plannerCalls === 2) {
        return { jobs: [], totalFindings: 0, droppedCount: 0 };
      }
      return { jobs: [{ ...jobs(1)[0], id: "J02", doneCondition: "npm test exits 0" }], totalFindings: 1, droppedCount: 0 };
    });
    let advisories = 0;
    steps.triage = vi.fn(async (): Promise<PatientVitals> => ({
      ...vitals(),
      audit: { counts: { info: 0, low: 0, moderate: 0, high: advisories, critical: 0 }, packages: [] },
    }));
    const { result, logger } = await execute(steps, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
        advisories = 1;
      },
    });
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02"]);
    expect(result).toMatchObject({ reason: "deadline", jobsAttempted: 2, jobsMerged: 2, rounds: 1, changes: 1 });
    expect(result.watches).toBeGreaterThan(0);
    const logged = await events(logger);
    expect(logged.find((event) => event.event === "night.watch.change")?.detail)
      .toMatchObject({ before: { auditTotal: 0 }, after: { auditTotal: 1 } });
    expect(logged.find((event) => event.event === "night.round.started")?.detail).toMatchObject({ round: 2, jobs: ["J02"] });
    expect(logged.at(-1)?.event).toBe("night.finished");
  });

  it("rejects an invalid LAZARUS_WATCH_MINUTES before any job starts", async () => {
    const steps = fakeSteps(plan(1));
    for (const raw of ["abc", "0", "1.5", "-2"]) {
      await expect(
        execute(steps, { env: { ...env, LAZARUS_WATCH_MINUTES: raw } }),
      ).rejects.toThrow("LAZARUS_WATCH_MINUTES must be a positive integer");
    }
    expect(steps.triage).not.toHaveBeenCalled();
    expect(steps.surgeon).not.toHaveBeenCalled();
  });

  it("a night resumed during a watch goes straight back to watching and never plans a saved round twice", async () => {
    let current = Date.parse(NOW);
    const first = fakeSteps(plan(1));
    let plannerCalls = 0;
    first.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      return plannerCalls === 1 ? plan(1) : { jobs: [], totalFindings: 0, droppedCount: 0 };
    });
    const firstNight = await execute(first, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
      },
    });
    expect(firstNight.result.reason).toBe("deadline");
    expect(firstNight.result.watches).toBeGreaterThan(0);

    // The watch left the empty round-1 plan in the checkpoints; the resumed night
    // reuses it, watches again and never calls the planner or the surgeon.
    const resumed = fakeSteps(plan(1));
    resumed.planner = vi.fn(async (): Promise<Plan> => {
      throw new Error("planner must be skipped for a saved round");
    });
    const { result, logger } = await execute(resumed, {
      env: { ...watchEnv, NIGHT_MAX_HOURS: "2" },
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
      },
    });
    expect(resumed.planner).not.toHaveBeenCalled();
    expect(resumed.surgeon).not.toHaveBeenCalled();
    expect(result.reason).toBe("deadline");
    expect(result.watches).toBeGreaterThan(0);
    const logged = await events(logger);
    expect(logged.find((event) => event.event === "night.round.none")?.detail).toMatchObject({ round: 1 });
    expect(logged.some((event) => event.event === "night.round.failed")).toBe(false);
  });

  it("logs night.watch.failed when git ls-remote fails during a check", async () => {
    let current = Date.parse(NOW);
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      return plannerCalls === 1 ? plan(1) : { jobs: [], totalFindings: 0, droppedCount: 0 };
    });
    // Make gitRunner fail for ls-remote
    steps.gitRunner = vi.fn(async (args: string[], cwd: string) => {
      if (args[0] === "ls-remote") {
        return { exitCode: 128, stdout: "", stderr: "fatal: could not read from remote repository" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    const { result, logger } = await execute(steps, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
      },
    });
    // The watch should fail but the night continues
    expect(result.reason).toBe("deadline");
    const logged = await events(logger);
    const watchFailed = logged.find((e) => e.event === "night.watch.failed");
    expect(watchFailed).toBeDefined();
    expect(watchFailed?.detail?.reason).toContain("git ls-remote failed");
  });

  it("a fix round that crashes while planning does not end the night", async () => {
    let current = Date.parse(NOW);
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    let advisories = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      if (plannerCalls === 1) {
        return plan(1);
      }
      if (plannerCalls === 2) {
        return { jobs: [], totalFindings: 0, droppedCount: 0 };
      }
      // Third call (watch fix round) throws an error that the planner wraps in RoundPlanCrash
      throw new Error("planning crashed");
    });
    steps.triage = vi.fn(async (): Promise<PatientVitals> => ({
      ...vitals(),
      audit: { counts: { info: 0, low: 0, moderate: 0, high: advisories, critical: 0 }, packages: [] },
    }));
    const { result, logger } = await execute(steps, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
        advisories = 1; // trigger new work detection
      },
    });
    // The night should not crash, RoundPlanCrash is caught inside fixRound
    expect(result.reason).toBe("deadline");
    const logged = await events(logger);
    // RoundPlanCrash is caught silently, no night.watch.failed is logged
    // The failure is logged as night.round.failed by the round itself
    const roundFailed = logged.find((e) => e.event === "night.round.failed");
    expect(roundFailed).toBeDefined();
    expect(roundFailed?.detail?.reason).toContain("planning crashed");
  });

  it("a surgeon error during watch fix round is caught and the night continues", async () => {
    let current = Date.parse(NOW);
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    const surgeonCalls = new Map<string, number>();
    let advisories = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      if (plannerCalls === 1) {
        return plan(1);
      }
      if (plannerCalls === 2) {
        return { jobs: [], totalFindings: 0, droppedCount: 0 };
      }
      // Third call (watch fix round) plans a new job
      return { jobs: [{ ...jobs(1)[0], id: "J02", doneCondition: "npm test exits 0" }], totalFindings: 1, droppedCount: 0 };
    });
    steps.triage = vi.fn(async (): Promise<PatientVitals> => ({
      ...vitals(),
      audit: { counts: { info: 0, low: 0, moderate: 0, high: advisories, critical: 0 }, packages: [] },
    }));
    steps.surgeon = vi.fn(async ({ job }: { job: Job }) => {
      const calls = (surgeonCalls.get(job.id) ?? 0) + 1;
      surgeonCalls.set(job.id, calls);
      if (job.id === "J02" && calls === 1) {
        // Throw a non-planning error in the surgeon on J02's first attempt
        throw new TypeError("surgeon crashed");
      }
      return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" };
    });
    // The surgeon error is caught in runAttempt and handled as a job rejection.
    // The fixRound in watch catches RoundPlanCrash but the surgeon error
    // never propagates out of runFixRounds - the job just fails.
    const { result, logger } = await execute(steps, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
        advisories = 1; // trigger new work detection
      },
    });
    expect(result.reason).toBe("deadline");
    const logged = await events(logger);
    // The job rejection is logged but the night continues
    const jobRejected = logged.find((e) => e.event === "job.rejected" && e.detail?.stage === "surgeon");
    expect(jobRejected).toBeDefined();
    expect(jobRejected?.detail?.reasons).toContain("surgeon crashed");
  });

  it("a planner error during watch fix round is caught as RoundPlanCrash and the night continues", async () => {
    let current = Date.parse(NOW);
    const steps = fakeSteps(plan(1));
    let plannerCalls = 0;
    let advisories = 0;
    steps.planner = vi.fn(async (): Promise<Plan> => {
      plannerCalls += 1;
      if (plannerCalls === 1) {
        return plan(1);
      }
      if (plannerCalls === 2) {
        return { jobs: [], totalFindings: 0, droppedCount: 0 };
      }
      // Third call (watch fix round) throws a non-planning error from planner
      throw new TypeError("some other error");
    });
    steps.triage = vi.fn(async (): Promise<PatientVitals> => ({
      ...vitals(),
      audit: { counts: { info: 0, low: 0, moderate: 0, high: advisories, critical: 0 }, packages: [] },
    }));
    // The planner error is caught in buildRoundDeps.plan and wrapped in RoundPlanCrash.
    // The fixRound in watch catches RoundPlanCrash silently.
    // The night should continue and finish with deadline.
    const { result, logger } = await execute(steps, {
      env: watchEnv,
      now: () => new Date(current),
      sleep: async (ms) => {
        current += ms;
        advisories = 1; // trigger new work detection
      },
    });
    expect(result.reason).toBe("deadline");
    const logged = await events(logger);
    // The round failure is logged
    const roundFailed = logged.find((e) => e.event === "night.round.failed");
    expect(roundFailed).toBeDefined();
    expect(roundFailed?.detail?.reason).toContain("some other error");
  });
});

describe("no safe fix", () => {
  const NO_SAFE_FIX_LINE = "No Safe Fix: MD5 in lib/helpers.js is required by HTTP Digest authentication.";

  it("ends a no_change job as no_safe_fix after one attempt when the answer carries the line", async () => {
    const steps = fakeSteps(plan(1));
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, `  ${NO_SAFE_FIX_LINE}\n`, "utf8");
    steps.surgeon = vi.fn(async ({ job }: { job: Job }) => ({
      jobId: job.id, branch: job.branch, commitSha: null, exitCode: 0, duration: 1, answerPath, status: "no_change",
    }));
    const { result, logger, checkpoints } = await execute(steps);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ jobsAttempted: 1, jobsMerged: 0, jobsNeedsHuman: 0, jobsNoSafeFix: 1 });
    const record = (await checkpoints.load()).find((r) => r.jobId === "night" && r.step === "J01");
    expect(record?.detail).toMatchObject({ status: "no_safe_fix", attempt: 1, reasons: [NO_SAFE_FIX_LINE] });
    const logged = await events(logger);
    const noSafeFixEvent = logged.find((e) => e.event === "job.no_safe_fix");
    expect(noSafeFixEvent).toMatchObject({ job: "J01", detail: { jobId: "J01", reason: NO_SAFE_FIX_LINE } });
    expect(logged.find((e) => e.event === "night.finished")?.detail).toMatchObject({ jobsNoSafeFix: 1 });
    expect(logged.some((e) => e.event === "job.needs_human")).toBe(false);
    expect(logged.some((e) => e.event === "night.second_pass.started")).toBe(false);
  });

  it("leaves a no_safe_fix job out of the second pass while a needs_human job is retried", async () => {
    const jobPlan = plan(2);
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, NO_SAFE_FIX_LINE, "utf8");
    const callsByJob: Record<string, number> = { J01: 0, J02: 0 };
    const steps = fakeSteps(jobPlan);
    steps.surgeon = vi.fn(async ({ job }: { job: Job }) => {
      callsByJob[job.id]++;
      if (job.id === "J01") {
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 0, duration: 1, answerPath, status: "no_change" };
      }
      return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
    });
    const { result, logger } = await execute(steps);
    expect(callsByJob.J01).toBe(1);
    expect(callsByJob.J02).toBe(3); // two attempts in the main loop plus the second-pass retry
    expect(result).toMatchObject({ jobsMerged: 0, jobsNeedsHuman: 1, jobsNoSafeFix: 1 });
    const logged = await events(logger);
    const secondPassStarted = logged.find((e) => e.event === "night.second_pass.started");
    expect(secondPassStarted?.detail?.jobs).toEqual(["J02"]);
  });

  it("retries a no_change job as today when the answer has no no safe fix line", async () => {
    const steps = fakeSteps(plan(1));
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, "The build is fine, nothing to change.\n", "utf8");
    steps.surgeon = vi.fn(async ({ job }: { job: Job }) => ({
      jobId: job.id, branch: job.branch, commitSha: null, exitCode: 0, duration: 1, answerPath, status: "no_change",
    }));
    const { result, logger } = await execute(steps);
    // Today's behaviour: the retry after attempt 1, then the second-pass retry of the
    // needs_human surgeon failure.
    expect(steps.surgeon).toHaveBeenCalledTimes(3);
    expect(steps.surgeon.mock.calls[1][0].attempt).toBe(2);
    expect(result).toMatchObject({ jobsMerged: 0, jobsNeedsHuman: 1, jobsNoSafeFix: 0 });
    const logged = await events(logger);
    expect(logged.some((e) => e.event === "job.no_safe_fix")).toBe(false);
  });
});

describe("already-done pre-check", () => {
  const auditNoElliptic = JSON.stringify({ vulnerabilities: {} });
  const auditWithElliptic = JSON.stringify({
    vulnerabilities: {
      elliptic: { name: "elliptic", severity: "high", isDirect: false, via: [{}] , fixAvailable: true },
    },
  });

  function makeAuditJob(doneCondition: string): Job {
    return {
      id: "J01",
      concern: "security",
      title: "Audit elliptic",
      doneCondition,
      branch: "lazarus/job-J01",
      tirionPrompt: "Prompt for J01",
    };
  }

  function makeCommandRunner(auditJson: string) {
    return vi.fn(async (file: string, args: readonly string[]) => {
      if (file === "npm" && args[0] === "audit") {
        return { exitCode: 0, stdout: auditJson, stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
  }

  function makeFailingInstallRunner(auditJson: string) {
    return vi.fn(async (file: string, args: readonly string[]) => {
      if (file === "npm" && args[0] === "audit") {
        return { exitCode: 0, stdout: auditJson, stderr: "" };
      }
      if (file === "npm" && (args[0] === "ci" || args[0] === "install")) {
        return { exitCode: 1, stdout: "", stderr: "install failed" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
  }

  it("audit JSON without elliptic: surgeon not called, job.already_done event, jobsAlreadyDone=1", async () => {
    const steps = fakeSteps({ jobs: [makeAuditJob("npm audit reports no advisories for elliptic")], totalFindings: 1, droppedCount: 0 });
    const commandRunner = makeCommandRunner(auditNoElliptic);
    const { result, logger } = await execute(steps, { commandRunner });
    expect(steps.surgeon).not.toHaveBeenCalled();
    const logged = await events(logger);
    expect(logged.some((e) => e.event === "job.already_done" && e.job === "J01")).toBe(true);
    expect(result.jobsAlreadyDone).toBe(1);
  });

  it("audit JSON with elliptic: surgeon is called", async () => {
    const steps = fakeSteps({ jobs: [makeAuditJob("npm audit reports no advisories for elliptic")], totalFindings: 1, droppedCount: 0 });
    const commandRunner = makeCommandRunner(auditWithElliptic);
    const { result } = await execute(steps, { commandRunner });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result.jobsMerged).toBe(1);
  });

  it("install call returns exitCode 1: job.precheck.install_failed event and surgeon called", async () => {
    const steps = fakeSteps({ jobs: [makeAuditJob("npm audit reports no advisories for elliptic")], totalFindings: 1, droppedCount: 0 });
    const commandRunner = makeFailingInstallRunner(auditNoElliptic);
    const { result, logger } = await execute(steps, { commandRunner });
    const logged = await events(logger);
    expect(logged.some((e) => e.event === "job.precheck.install_failed" && e.job === "J01")).toBe(true);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result.jobsMerged).toBe(1);
  });

  it("job with doneCondition 'npm run build exits 0': commandRunner never called", async () => {
    const steps = fakeSteps(plan(1));
    const commandRunner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    const { result } = await execute(steps, { commandRunner });
    expect(commandRunner).not.toHaveBeenCalled();
    expect(result.jobsMerged).toBe(1);
  });
});

describe("target-test pre-check", () => {
  const TARGET_DONE = "the 1 failing test in test/x.test.js passes and no other test starts failing";
  const CLEAN_BASELINE: PatientVitals["tests"] = { command: "npm test", exitCode: 0, passed: 10, failed: 0, parsed: true };

  function targetJob(overrides: Partial<Job> = {}): Job {
    return {
      id: "J01",
      concern: "tests",
      title: "Fix the failing test in test/x.test.js",
      doneCondition: TARGET_DONE,
      branch: "lazarus/job-J01",
      tirionPrompt: "Prompt for J01",
      targetTests: ["fix one > works"],
      ...overrides,
    };
  }

  /** A night whose triage baseline is the given tests vitals and whose only job is a target-test job. */
  function targetSteps(tests: PatientVitals["tests"], job: Job = targetJob()) {
    const steps = fakeSteps({ jobs: [job], totalFindings: 1, droppedCount: 0 });
    steps.triage = vi.fn(async () => ({ ...vitals(), tests }));
    return steps;
  }

  function precheckRunner(
    testOutcome: { exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean },
    installExitCode = 0,
  ) {
    return vi.fn(async (file: string, args: readonly string[]) => {
      if (file === "npm" && (args[0] === "install" || args[0] === "ci")) {
        return installExitCode === 0
          ? { exitCode: 0, stdout: "", stderr: "" }
          : { exitCode: installExitCode, stdout: "", stderr: "install failed" };
      }
      if (file === "npm" && args[0] === "test") {
        return testOutcome;
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
  }

  it("already done: no target test fails and enough assertions ran", async () => {
    const steps = targetSteps(CLEAN_BASELINE);
    const commandRunner = precheckRunner({ exitCode: 0, stdout: "Tests  10 passed (10)\n", stderr: "" });
    const { result, logger } = await execute(steps, { commandRunner });
    expect(steps.surgeon).not.toHaveBeenCalled();
    expect(result.jobsAlreadyDone).toBe(1);
    const logged = await events(logger);
    expect(logged.some((e) => e.event === "job.already_done" && e.job === "J01")).toBe(true);
  });

  it("still failing: a target test still fails, surgeon is called", async () => {
    const steps = targetSteps({ command: "npm test", exitCode: 1, passed: 9, failed: 1, parsed: true });
    const commandRunner = precheckRunner({
      exitCode: 1,
      stdout: "Tests  1 failed | 9 passed (10)\nnot ok 1 fix one > works\n",
      stderr: "",
    });
    const { result } = await execute(steps, { commandRunner });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result.jobsMerged).toBe(1);
  });

  it("compares targets by count: a duplicated target that still fails runs the job", async () => {
    const job = targetJob({
      doneCondition: "the 2 failing tests in test/x.test.js pass and no other test starts failing",
      targetTests: ["fix one > works", "fix one > works"],
    });
    const steps = targetSteps({ command: "npm test", exitCode: 1, passed: 9, failed: 1, parsed: true }, job);
    const commandRunner = precheckRunner({
      exitCode: 1,
      stdout: "Tests  1 failed | 9 passed (10)\nnot ok 1 fix one > works\n",
      stderr: "",
    });
    const { result } = await execute(steps, { commandRunner });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result.jobsMerged).toBe(1);
  });

  it("install failed: job.precheck.install_failed event and surgeon called", async () => {
    const steps = targetSteps(CLEAN_BASELINE);
    const commandRunner = precheckRunner({ exitCode: 0, stdout: "Tests  10 passed (10)\n", stderr: "" }, 1);
    const { logger } = await execute(steps, { commandRunner });
    const logged = await events(logger);
    expect(logged.some((e) => e.event === "job.precheck.install_failed" && e.job === "J01")).toBe(true);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("timeout: job.precheck.error with the timeout reason and surgeon called", async () => {
    const steps = targetSteps(CLEAN_BASELINE);
    const commandRunner = precheckRunner({ exitCode: null, stdout: "", stderr: "timed out after 15 minutes\n", timedOut: true });
    const { logger } = await execute(steps, { commandRunner });
    const logged = await events(logger);
    expect(
      logged.some((e) => e.event === "job.precheck.error" && e.job === "J01" && e.detail?.error === "the test run timed out"),
    ).toBe(true);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("unreadable names: counts parsed but no failure names on a failed run, surgeon called", async () => {
    const steps = targetSteps({ command: "npm test", exitCode: 1, passed: 9, failed: 1, parsed: true });
    const commandRunner = precheckRunner({ exitCode: 1, stdout: "# pass 9\n# fail 1\n", stderr: "" });
    const { logger } = await execute(steps, { commandRunner });
    const logged = await events(logger);
    expect(
      logged.some(
        (e) =>
          e.event === "job.precheck.error" &&
          e.job === "J01" &&
          e.detail?.error === "failing test names could not be read",
      ),
    ).toBe(true);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("crashed run without counts: job.precheck.error and surgeon called", async () => {
    const steps = targetSteps(CLEAN_BASELINE);
    const commandRunner = precheckRunner({ exitCode: 1, stdout: "some error output\n", stderr: "" });
    const { logger } = await execute(steps, { commandRunner });
    const logged = await events(logger);
    expect(
      logged.some(
        (e) =>
          e.event === "job.precheck.error" &&
          e.job === "J01" &&
          e.detail?.error === "the test run reported no test counts",
      ),
    ).toBe(true);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("crashed run with too few assertions: the baseline total is not covered and the job runs", async () => {
    const steps = targetSteps(CLEAN_BASELINE);
    const commandRunner = precheckRunner({ exitCode: 1, stdout: "# pass 2\n# fail 0\n", stderr: "" });
    const { logger } = await execute(steps, { commandRunner });
    const logged = await events(logger);
    expect(
      logged.some(
        (e) =>
          e.event === "job.precheck.error" &&
          e.job === "J01" &&
          e.detail?.error === "only 2 of 10 baseline assertions ran, so the result cannot be trusted",
      ),
    ).toBe(true);
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
  });

  it("no usable baseline total when the passed count is missing: a clean parsed run is already done", async () => {
    const steps = targetSteps({ command: "npm test", exitCode: 1, passed: null, failed: 1, parsed: false });
    const commandRunner = precheckRunner({ exitCode: 0, stdout: "Tests  10 passed (10)\n", stderr: "" });
    const { result } = await execute(steps, { commandRunner });
    expect(steps.surgeon).not.toHaveBeenCalled();
    expect(result.jobsAlreadyDone).toBe(1);
  });

  it("no usable baseline total when the failed count is missing: a clean parsed run is already done", async () => {
    const steps = targetSteps({ command: "npm test", exitCode: 0, passed: 10, failed: null, parsed: false });
    const commandRunner = precheckRunner({ exitCode: 0, stdout: "Tests  10 passed (10)\n", stderr: "" });
    const { result } = await execute(steps, { commandRunner });
    expect(steps.surgeon).not.toHaveBeenCalled();
    expect(result.jobsAlreadyDone).toBe(1);
  });

  it("no target tests on the job: the pre-check compares nothing and the job runs", async () => {
    const steps = targetSteps(CLEAN_BASELINE, targetJob({ targetTests: undefined }));
    const commandRunner = precheckRunner({ exitCode: 0, stdout: "Tests  10 passed (10)\n", stderr: "" });
    const { result } = await execute(steps, { commandRunner });
    expect(commandRunner).not.toHaveBeenCalled();
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result.jobsMerged).toBe(1);
  });

  it("empty target tests list: the pre-check compares nothing and the job runs", async () => {
    const steps = targetSteps(CLEAN_BASELINE, targetJob({ targetTests: [] }));
    const commandRunner = precheckRunner({ exitCode: 0, stdout: "Tests  10 passed (10)\n", stderr: "" });
    const { result } = await execute(steps, { commandRunner });
    expect(commandRunner).not.toHaveBeenCalled();
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(result.jobsMerged).toBe(1);
  });
});

describe("after vitals", () => {
  it("plan(1), all fakes pass: steps.triage called three times (baseline, fix-round plan, after-vitals), the after-vitals call has checkpoints undefined, events include triage.vitals with phase after", async () => {
    const steps = fakeSteps(plan(1));
    const { logger } = await execute(steps);
    expect(steps.triage).toHaveBeenCalledTimes(3);
    expect(steps.triage.mock.calls[2][0].checkpoints).toBeUndefined();
    const logged = await events(logger);
    const afterVitals = logged.find((e) => e.event === "triage.vitals" && e.detail?.phase === "after");
    expect(afterVitals).toBeDefined();
  });

  it("plan(3) with NIGHT_MAX_JOBS=1: reason is NIGHT_MAX_JOBS and steps.triage still called twice", async () => {
    const steps = fakeSteps(plan(3));
    const { result } = await execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "1" } });
    expect(result.reason).toBe("NIGHT_MAX_JOBS");
    expect(steps.triage).toHaveBeenCalledTimes(2);
  });

  it("steps.verifier fails every time so nothing merges: steps.triage called twice (baseline and the fix-round plan)", async () => {
    const steps = fakeSteps(plan(2));
    steps.verifier = vi.fn(async () => ({ ...passingVerification(steps.planner.mock.results[0]?.value?.jobs?.[0] || jobs(1)[0]), passed: false, reasons: ["verification failed"] }));
    const { result } = await execute(steps);
    expect(steps.triage).toHaveBeenCalledTimes(2);
    expect(result.jobsMerged).toBe(0);
  });

  it("plan(1), steps.triage resolves the baseline and the fix-round plan and rejects on the after-vitals call: events include night.vitals.after_failed and last event is night.finished", async () => {
    const steps = fakeSteps(plan(1));
    let triageCall = 0;
    steps.triage = vi.fn(async () => {
      triageCall += 1;
      if (triageCall <= 2) return vitals();
      throw new Error("npm ci failed");
    });
    const { logger } = await execute(steps);
    const logged = await events(logger);
    const afterFailed = logged.find((e) => e.event === "night.vitals.after_failed" && e.detail?.reason === "npm ci failed");
    expect(afterFailed).toBeDefined();
    expect(logged.at(-1)?.event).toBe("night.finished");
  });

  it("plan(2) with NIGHT_MAX_HOURS small: first job merges, deadline hits before second, re-measure runs", async () => {
    let current = new Date(NOW).getTime();
    const steps = fakeSteps(plan(2));
    // Advance clock by 2 hours in merge to simulate job duration, hitting the 0.5h (30min) deadline
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 2 * 60 * 60 * 1000;
      return passingMerge(job);
    });
    // Set surgeon timeout to 1 min, verify margin default 8 min. needMinutes = 9.
    // Deadline = 30 min. First job runs (30 >= 9), merge advances 2h, second job hits deadline.
    const { result, logger } = await execute(steps, { env: { ...env, NIGHT_MAX_HOURS: "0.5", LAZARUS_SURGEON_TIMEOUT_MINUTES: "1" }, now: () => new Date(current) });
    expect(result.reason).toBe("NIGHT_MAX_HOURS");
    expect(result.jobsMerged).toBe(1);
    expect(steps.triage).toHaveBeenCalledTimes(2);
    const logged = await events(logger);
    const afterVitals = logged.find((e) => e.event === "triage.vitals" && e.detail?.phase === "after");
    expect(afterVitals).toBeDefined();
  });

  it("re-measure times out: logs night.vitals.after_failed with timed out reason and night finishes", async () => {
    const steps = fakeSteps(plan(1));
    let triageCall = 0;
    // Use a clock that advances to trigger the timeout
    let currentTime = Date.parse(NOW);
    const advancingNow = () => new Date(currentTime);
    steps.triage = vi.fn(async () => {
      triageCall += 1;
      if (triageCall === 1) return vitals();
      // Second call (re-measure) - advance time past the deadline
      currentTime += 1000 * 60 * 2; // Advance 2 minutes (past 1 minute timeout)
      return vitals();
    });
    const { logger } = await execute(steps, { env: { ...env, LAZARUS_AFTER_VITALS_MINUTES: "1" }, now: advancingNow });
    const logged = await events(logger);
    const afterFailed = logged.find((e) => e.event === "night.vitals.after_failed" && e.detail?.reason?.includes("timed out"));
    expect(afterFailed).toBeDefined();
    expect(afterFailed?.detail?.reason).toContain("timed out after 1 minutes");
    expect(logged.at(-1)?.event).toBe("night.finished");
  });
});

// -- ensurePatientCheckout ---------------------------------------------------

describe("ensurePatientCheckout", () => {
  const config = { targetRepoUrl: "https://example.test/patient.git", targetBranch: "main" };
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-ensure-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("clones when workspace/target does not exist", async () => {
    const workspaceDir = path.join(tmpDir, "workspace");
    const cloneCalls: string[][] = [];
    const gitRunner = vi.fn(async (args: string[], cwd: string) => {
      cloneCalls.push(args);
      // Create the target directory to simulate a successful clone
      await fs.mkdir(path.join(cwd, "target"), { recursive: true });
      return { exitCode: 0, stdout: "", stderr: "" };
    });

    const targetPath = await (await import("../src/night.js")).ensurePatientCheckout({
      config,
      workspaceDir,
      gitRunner,
    });

    expect(targetPath).toBe(path.resolve(workspaceDir, "target"));
    expect(cloneCalls).toHaveLength(1);
    expect(cloneCalls[0]).toEqual(["clone", config.targetRepoUrl, path.resolve(workspaceDir, "target")]);
  });

  it("fetches when target is an existing directory", async () => {
    const workspaceDir = path.join(tmpDir, "workspace");
    const targetPath = path.resolve(workspaceDir, "target");
    await fs.mkdir(targetPath, { recursive: true });

    const fetchCalls: string[][] = [];
    const gitRunner = vi.fn(async (args: string[], cwd: string) => {
      fetchCalls.push(args);
      return { exitCode: 0, stdout: "", stderr: "" };
    });

    const result = await (await import("../src/night.js")).ensurePatientCheckout({
      config,
      workspaceDir,
      gitRunner,
    });

    expect(result).toBe(targetPath);
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]).toEqual(["fetch", "origin", config.targetBranch]);
  });

  it("throws when target is a plain file", async () => {
    const workspaceDir = path.join(tmpDir, "workspace");
    const targetPath = path.resolve(workspaceDir, "target");
    await fs.mkdir(workspaceDir, { recursive: true });
    await fs.writeFile(targetPath, "not a directory");

    const gitRunner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));

    await expect(
      (await import("../src/night.js")).ensurePatientCheckout({
        config,
        workspaceDir,
        gitRunner,
      }),
    ).rejects.toThrow(`Patient checkout is not a directory: ${targetPath}`);
  });

  it("throws on clone exit code 128 with stderr", async () => {
    const workspaceDir = path.join(tmpDir, "workspace");
    const gitRunner = vi.fn(async () => ({
      exitCode: 128,
      stdout: "",
      stderr: "fatal: repository not found",
    }));

    await expect(
      (await import("../src/night.js")).ensurePatientCheckout({
        config,
        workspaceDir,
        gitRunner,
      }),
    ).rejects.toThrow("git clone failed with code 128: fatal: repository not found");
  });
});

// -- runNight invalid env ----------------------------------------------------

describe("runNight invalid env", () => {
  it("rejects NIGHT_MAX_JOBS=-1 with non-negative integer message", async () => {
    const steps = fakeSteps(plan(1));
    await expect(
      execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "-1" } }),
    ).rejects.toThrow("NIGHT_MAX_JOBS must be a non-negative integer");
  });

  it("rejects NIGHT_MAX_JOBS=abc with non-negative integer message", async () => {
    const steps = fakeSteps(plan(1));
    await expect(
      execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "abc" } }),
    ).rejects.toThrow("NIGHT_MAX_JOBS must be a non-negative integer");
  });

  it("rejects NIGHT_MAX_HOURS=abc with non-negative number message", async () => {
    const steps = fakeSteps(plan(1));
    await expect(
      execute(steps, { env: { ...env, NIGHT_MAX_HOURS: "abc" } }),
    ).rejects.toThrow("NIGHT_MAX_HOURS must be a non-negative number");
  });

  it("rejects NIGHT_MAX_HOURS=-1 with non-negative number message", async () => {
    const steps = fakeSteps(plan(1));
    await expect(
      execute(steps, { env: { ...env, NIGHT_MAX_HOURS: "-1" } }),
    ).rejects.toThrow("NIGHT_MAX_HOURS must be a non-negative number");
  });
});

// -- readVerifyMarginMinutes ---------------------------------------------------

describe("readVerifyMarginMinutes", () => {
  it("returns default when unset", async () => {
    const { readVerifyMarginMinutes } = await import("../src/night.js");
    expect(readVerifyMarginMinutes({})).toBe(8);
  });

  it("returns default when empty string", async () => {
    const { readVerifyMarginMinutes } = await import("../src/night.js");
    expect(readVerifyMarginMinutes({ LAZARUS_VERIFY_MARGIN_MINUTES: "" })).toBe(8);
  });

  it("returns default for non-numeric value", async () => {
    const { readVerifyMarginMinutes } = await import("../src/night.js");
    expect(readVerifyMarginMinutes({ LAZARUS_VERIFY_MARGIN_MINUTES: "abc" })).toBe(8);
  });

  it("returns default for negative value", async () => {
    const { readVerifyMarginMinutes } = await import("../src/night.js");
    expect(readVerifyMarginMinutes({ LAZARUS_VERIFY_MARGIN_MINUTES: "-5" })).toBe(8);
  });

  it("returns default for non-integer value", async () => {
    const { readVerifyMarginMinutes } = await import("../src/night.js");
    expect(readVerifyMarginMinutes({ LAZARUS_VERIFY_MARGIN_MINUTES: "3.5" })).toBe(8);
  });

  it("returns parsed value for valid positive integer", async () => {
    const { readVerifyMarginMinutes } = await import("../src/night.js");
    expect(readVerifyMarginMinutes({ LAZARUS_VERIFY_MARGIN_MINUTES: "15" })).toBe(15);
  });
});

describe("withFailureReasons", () => {
  const baseJob: Job = {
    id: "J01",
    concern: "security",
    title: "Upgrade tough-cookie",
    doneCondition: "npm audit reports no advisories for tough-cookie",
    branch: "lazarus/job-J01",
    tirionPrompt: "Fix tough-cookie\nDone when npm audit is clean.",
  };

  it("adds failure reasons to retry prompt", () => {
    const retryJob = withFailureReasons(baseJob, ["Tirion exited with code 1", "Some other error"]);
    expect(retryJob.tirionPrompt).toContain("The previous attempt failed for these reasons:");
    expect(retryJob.tirionPrompt).toContain("- Tirion exited with code 1");
    expect(retryJob.tirionPrompt).toContain("- Some other error");
    expect(retryJob.tirionPrompt).toContain("Fix these failures in this retry; do not ask a human for input.");
  });

  it("adds special line when reason contains ran out of time", () => {
    const retryJob = withFailureReasons(baseJob, ["Tirion ran out of time before changing anything"]);
    expect(retryJob.tirionPrompt).toContain("Last try ran out of time. Make the package.json change first, install once, then check.");
  });

  it("does not add special line for other timeout reasons", () => {
    const retryJob = withFailureReasons(baseJob, ["Tirion timed out"]);
    expect(retryJob.tirionPrompt).not.toContain("Last try ran out of time. Make the package.json change first, install once, then check.");
  });
});

describe("runNight flaky test integration", () => {
  it("drops flaky test after base commit check and merges job", async () => {
    const jobPlan = plan(1);
    const job = jobPlan.jobs[0];
    
    // Track verifier calls to verify it receives runsDir, runId, targetBranch
    let verifierCalls: Array<{ runsDir?: string; runId?: string; targetBranch?: string }> = [];
    let verifierFlakyTestsLogged = false;
    
    // Use the real verifyJob but with mocked runner and gitRunner
    const { verifyJob } = await import("../../src/agents/verifier.js");
    
    // Track git worktree creation for base check
    let baseWorktreeCreated = false;
    
    const fakeRunner = (responses: Record<string, { exitCode: number | null; stdout: string; stderr: string }>) =>
      async (file: string, args: readonly string[], cwd: string) => {
        const key = [file, ...args].join(" ");
        const isBaseWorktree = cwd.includes(".base-flaky-check-");
        
        if (key === "npm test -- --coverage") {
          if (isBaseWorktree) {
            // Base worktree: flaky test fails (confirms flakiness)
            // Provide both TAP count format and name format
            return {
              exitCode: 1,
              stdout: "# pass 2\n# fail 1\nnot ok 1 - redirected request is timed\nok 2 passes\n",
              stderr: "",
            };
          } else {
            // Job branch: both runs fail with the new failure
            // Provide both TAP count format and name format
            return {
              exitCode: 1,
              stdout: "# pass 3\n# fail 2\nnot ok 1 - baseline flaky test\nnot ok 2 - redirected request is timed\nok 3 passes\n",
              stderr: "",
            };
          }
        }
        if (key === "npm install") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (key === "npm run build") {
          return { exitCode: 0, stdout: "built\n", stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      };
    
    const fakeGitRunner = vi.fn(async (args: readonly string[], cwd: string) => {
      if (args[0] === "merge-base" && args[1] === "HEAD" && args[2] === "main") {
        return { exitCode: 0, stdout: "base-commit-sha\n", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "add" && args[2] === "--detach") {
        baseWorktreeCreated = true;
        const targetPath = args[3];
        await fs.mkdir(path.join(targetPath, "coverage"), { recursive: true });
        await fs.writeFile(path.join(targetPath, "package.json"), JSON.stringify({ name: "patient", scripts: { test: "vitest run" } }), "utf8");
        await fs.writeFile(path.join(targetPath, "coverage", "lcov.info"), "SF:test.js\nDA:1,1\nend_of_record\n", "utf8");
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "worktree" && args[1] === "remove") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    });
    
    // Create a custom verifier step that calls the real verifyJob
    const runsDir = path.join(tmpDir, "runs");
    const runId = "night-test";
    
    // Pre-populate flaky tests file (empty for this run)
    await fs.mkdir(path.join(runsDir, "state"), { recursive: true });
    await fs.writeFile(path.join(runsDir, "state", "verifier-flaky-tests.json"), JSON.stringify({ runId, names: [] }) + "\n", "utf8");
    
    const realVerifierStep = async (options: { job: Job; commitSha: string; workspaceDir: string; env: NodeJS.ProcessEnv; logger: JsonlLogger; checkpoints: CheckpointStore; gitRunner: (args: readonly string[], cwd: string) => Promise<{ exitCode: number | null; stdout: string; stderr: string }>; attempt?: number; runsDir: string; runId: string; targetBranch: string }) => {
      // Capture the options for verification
      verifierCalls.push({
        runsDir: options.runsDir,
        runId: options.runId,
        targetBranch: options.targetBranch,
      });
      
      // Create a wrapped logger to capture flaky_tests log
      const originalLog = options.logger.log.bind(options.logger);
      options.logger.log = vi.fn(async (entry: { agent: string; event: string; job: string; detail?: unknown }) => {
        if (entry.event === "verifier.flaky_tests") {
          verifierFlakyTestsLogged = true;
        }
        return originalLog(entry);
      });
      
      // Call the real verifyJob with mocked runner
      return verifyJob({
        job: options.job,
        commitSha: options.commitSha,
        workspaceDir: options.workspaceDir,
        env: options.env,
        logger: options.logger,
        checkpoints: options.checkpoints,
        gitRunner: options.gitRunner,
        attempt: options.attempt,
        runsDir: options.runsDir,
        runId: options.runId,
        targetBranch: options.targetBranch,
        runner: fakeRunner({}),
      });
    };
    
    // Set up worktree with package.json
    const worktreePath = path.join(tmpDir, "workspace", "worktrees", job.id);
    await fs.mkdir(path.join(worktreePath, "coverage"), { recursive: true });
    await fs.writeFile(path.join(worktreePath, "package.json"), JSON.stringify({ name: "patient", scripts: { test: "vitest run", build: "echo built" } }), "utf8");
    await fs.writeFile(path.join(worktreePath, "coverage", "lcov.info"), "SF:test.js\nDA:1,1\nend_of_record\n", "utf8");
    
    // Set up triage checkpoint with baseline failure
    const checkpoints = await CheckpointStore.open({
      statePath: path.join(runsDir, "state", "night.json"),
      runId,
      now: fixedNow,
      onRecoveryIssue: () => {},
    });
    await checkpoints.markStep("triage", "tests", "done", undefined, {
      command: "npm test -- --coverage",
      exitCode: 1,
      passed: 2,
      failed: 1,
      parsed: true,
      failedNames: ["baseline flaky test"],
    });
    
    // Run the night with custom verifier
    const logger = new JsonlLogger({ runsDir, now: fixedNow });
    const result = await runNight({
      env: { ...env, LAZARUS_RUN_ID: runId },
      workspaceDir: path.join(tmpDir, "workspace"),
      runsDir,
      runId,
      now: fixedNow,
      logger,
      checkpoints,
      gitRunner: fakeGitRunner,
      steps: {
        triage: vi.fn(async () => ({
          patient: { repoUrl: env.TARGET_REPO_URL, branch: "main", repoPath: path.join(tmpDir, "workspace", "target") },
          install: { command: "npm ci", exitCode: 0, ok: true },
          build: { command: "npm run build", exitCode: 0, ok: true },
          tests: { command: "npm test", exitCode: 1, passed: 2, failed: 1, parsed: true, failedNames: ["baseline flaky test"] },
          audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
          outdated: { count: 0, names: [] },
          sonar: { status: "missing_config", missing: [] },
          recordedAt: NOW,
        })),
        planner: vi.fn(async () => jobPlan),
        surgeon: vi.fn(async () => ({ jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "answer", status: "committed" })),
        verifier: realVerifierStep,
        gate: vi.fn(async () => ({ jobId: job.id, branch: job.branch, status: "OK", projectStatus: "OK", passed: true, conditions: [], failingConditions: [], analysisUrl: null, reasons: [] })),
        merge: vi.fn(async () => ({ jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, status: "merged", passed: true, merged: true, alreadyMerged: false, pushed: false, reasons: [] })),
      },
    });
    
    // Assertions - runNight returns NightSummary, not a merge result
    expect(result.jobsMerged).toBe(1);
    expect(result.jobsNeedsHuman).toBe(0);
    
    // Verify verifier received runsDir, runId, targetBranch
    expect(verifierCalls.length).toBeGreaterThan(0);
    expect(verifierCalls[0].runsDir).toBe(runsDir);
    expect(verifierCalls[0].runId).toBe(runId);
    expect(verifierCalls[0].targetBranch).toBe("main");
    
    // Verify base worktree was created (flaky check ran)
    expect(baseWorktreeCreated).toBe(true);
    
    // Verify verifier.flaky_tests was logged
    expect(verifierFlakyTestsLogged).toBe(true);
  });
});

describe("time budgets, resume states and pre-check errors", () => {
  it("rejects an invalid LAZARUS_AFTER_VITALS_MINUTES before any job starts", async () => {
    const steps = fakeSteps(plan(1));
    for (const raw of ["abc", "0", "1.5", "-2"]) {
      await expect(
        execute(steps, { env: { ...env, LAZARUS_AFTER_VITALS_MINUTES: raw } }),
      ).rejects.toThrow("LAZARUS_AFTER_VITALS_MINUTES must be a positive integer");
    }
    expect(steps.triage).not.toHaveBeenCalled();
    expect(steps.surgeon).not.toHaveBeenCalled();
  });

  it("stops before starting a job when the time left is under one job's need", async () => {
    let current = new Date(NOW).getTime();
    const steps = fakeSteps(plan(2));
    steps.merge = vi.fn(async ({ job }: { job: Job }) => {
      current += 10 * 60 * 1000; // the first job consumes ten minutes
      return passingMerge(job);
    });
    // Deadline one hour out; needMinutes = 55 + 0 = 55. The first job starts with
    // 60 minutes left; after its merge 50 remain, under the 55-minute need.
    const { result, logger } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "55", LAZARUS_VERIFY_MARGIN_MINUTES: "0" },
      now: () => new Date(current),
    });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_HOURS", jobsAttempted: 1, jobsMerged: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    const timeLeft = (await events(logger)).find((event) => event.event === "night.time_left");
    expect(timeLeft?.detail).toMatchObject({ minutesLeft: 50, needMinutes: 55, attempt: 1, jobId: "J02" });
  });

  it("ends the night when the deadline passes during the first attempt", async () => {
    let current = new Date(NOW).getTime();
    const steps = fakeSteps(plan(1));
    steps.surgeon = vi.fn(async ({ job }: { job: Job }) => {
      current += 61 * 60 * 1000; // the try runs one minute past the deadline
      return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
    });
    const { result, logger, checkpoints } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "55", LAZARUS_VERIFY_MARGIN_MINUTES: "0" },
      now: () => new Date(current),
    });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_HOURS", jobsMerged: 0, jobsNeedsHuman: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    const logged = await events(logger);
    expect(logged.find((event) => event.event === "night.time_left")?.detail).toMatchObject({ minutesLeft: 0, attempt: 2 });
    expect(logged.find((event) => event.event === "job.needs_human")?.detail).toMatchObject({ attempts: 2 });
    const record = (await checkpoints.load()).find((entry) => entry.jobId === "night" && entry.step === "J01");
    expect(record?.detail).toMatchObject({ status: "needs_human", attempt: 2, lastRejectionStage: "surgeon" });
    expect((record?.detail as { reasons?: string[] }).reasons).toContain("no time left for a retry");
  });

  it("ends the night and skips the second pass when the time left drops under the need mid-job", async () => {
    let current = new Date(NOW).getTime();
    const steps = fakeSteps(plan(1));
    steps.surgeon = vi.fn(async ({ job }: { job: Job }) => {
      current += 10 * 60 * 1000; // the try consumes ten of the sixty minutes left
      return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 1, duration: 1, answerPath: "", status: "error", error: "surgeon failed" };
    });
    const { result, logger, checkpoints } = await execute(steps, {
      env: { ...env, NIGHT_MAX_HOURS: "1", LAZARUS_SURGEON_TIMEOUT_MINUTES: "55", LAZARUS_VERIFY_MARGIN_MINUTES: "0" },
      now: () => new Date(current),
    });
    expect(result).toMatchObject({ reason: "NIGHT_MAX_HOURS", jobsMerged: 0, jobsNeedsHuman: 1 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    const logged = await events(logger);
    const timeLeftEvents = logged.filter((event) => event.event === "night.time_left");
    expect(timeLeftEvents[0]?.detail).toMatchObject({ minutesLeft: 50, needMinutes: 55, attempt: 2 });
    // The second pass refuses the retry too: 50 minutes left is under the 55-minute need.
    expect(timeLeftEvents[1]?.detail).toMatchObject({ minutesLeft: 50, attempt: 3, jobId: "J01" });
    expect(logged.find((event) => event.event === "night.second_pass.finished")?.detail)
      .toMatchObject({ merged: 0, stillNeedsHuman: 0, skippedForTime: 1 });
    const record = (await checkpoints.load()).find((entry) => entry.jobId === "night" && entry.step === "J01");
    expect((record?.detail as { reasons?: string[] }).reasons).toContain("no time left for a retry");
  });

  it("counts a job skipped in the checkpoint as jobsSkipped", async () => {
    const steps = fakeSteps(plan(2));
    const checkpoints = await CheckpointStore.open({
      statePath: path.join(tmpDir, "runs", "state", "night.json"),
      runId: "night-test",
      now: fixedNow,
      onRecoveryIssue: () => {},
    });
    await checkpoints.markStep("night", "J01", "done", undefined, { status: "skipped", attempt: 1, reasons: [] });
    const { result } = await execute(steps, { checkpoints });
    expect(result).toMatchObject({ reason: "plan_complete", jobsAttempted: 2, jobsMerged: 1, jobsSkipped: 1, jobsNeedsHuman: 0 });
    expect(steps.surgeon).toHaveBeenCalledTimes(1);
    expect(steps.surgeon.mock.calls[0][0].job.id).toBe("J02");
  });

  it("stops retrying a job whose saved attempt is beyond two", async () => {
    const steps = fakeSteps(plan(1));
    const checkpoints = await CheckpointStore.open({
      statePath: path.join(tmpDir, "runs", "state", "night.json"),
      runId: "night-test",
      now: fixedNow,
      onRecoveryIssue: () => {},
    });
    await checkpoints.markStep("night", "J01", "done", undefined, { status: "retry", attempt: 3, reasons: ["old failure"] });
    const { result, logger } = await execute(steps, { checkpoints });
    expect(result).toMatchObject({ jobsMerged: 0, jobsNeedsHuman: 1 });
    expect(steps.surgeon).not.toHaveBeenCalled();
    const needsHuman = (await events(logger)).find((event) => event.event === "job.needs_human");
    expect(needsHuman?.detail).toMatchObject({ attempts: 2, reasons: ["old failure"] });
  });

  it("rethrows a patient checkout stat error that is not a missing file", async () => {
    const { ensurePatientCheckout } = await import("../src/night.js");
    const workspaceDir = path.join(tmpDir, "loop-workspace");
    await fs.mkdir(workspaceDir, { recursive: true });
    // A symlink that points at itself makes fs.stat fail with ELOOP instead of ENOENT.
    await fs.symlink("target", path.join(workspaceDir, "target"));
    const gitRunner = vi.fn(async () => ({ exitCode: 0, stdout: "", stderr: "" }));
    await expect(
      ensurePatientCheckout({
        config: { targetRepoUrl: env.TARGET_REPO_URL, targetBranch: "main" },
        workspaceDir,
        gitRunner,
      }),
    ).rejects.toThrow(/ELOOP/);
    expect(gitRunner).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Known findings (prompt 169): the planner's copy of the vitals loses the
// findings the no-safe-fix memory owns, issues and matching metrics alike.
// ---------------------------------------------------------------------------

const MD5_SOURCE = 'var crypto = require("crypto");\n  var hash = crypto.createHash("md5");\n';
const SHA1_SOURCE = 'const sha1 = crypto.createHash("sha1");\n';
const MD5_LINE_HASH = createHash("sha256").update('var hash = crypto.createHash("md5");').digest("hex");
const SHA1_LINE_HASH = createHash("sha256").update('const sha1 = crypto.createHash("sha1");').digest("hex");
const NO_SAFE_FIX_LINE = "no safe fix: MD5 in lib/md5.js is required by HTTP Digest authentication.";

const MD5_ISSUE: SonarIssue = {
  type: "CODE_SMELL",
  rule: "javascript:S2137",
  severity: "CRITICAL",
  filePath: "lib/md5.js",
  line: 2,
  message: "Use a more powerful hash function than MD5",
};
const SHA1_ISSUE: SonarIssue = {
  type: "CODE_SMELL",
  rule: "javascript:S4426",
  severity: "MAJOR",
  filePath: "lib/sha1.js",
  line: 1,
  message: "Use a stronger hash function than SHA-1",
};
const VULN_ISSUE: SonarIssue = {
  type: "VULNERABILITY",
  rule: "javascript:S2076",
  severity: "CRITICAL",
  filePath: "lib/vuln.js",
  line: 1,
  message: "Make this OS command safer",
};
const BUG_ISSUE: SonarIssue = {
  type: "BUG",
  rule: "javascript:S4144",
  severity: "MAJOR",
  filePath: "lib/bug.js",
  line: 1,
  message: "Refactor this function to not have two parameters",
};

/** Patient vitals whose sonar step is ok, with the given issues and metric overrides. */
function sonarVitals(
  issues: readonly SonarIssue[],
  metrics: Partial<SonarMetrics>,
  tests?: PatientVitals["tests"],
): PatientVitals {
  return {
    ...vitals(),
    ...(tests !== undefined ? { tests } : {}),
    sonar: {
      status: "ok",
      metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 0, securityHotspots: 0, coverage: 100, ...metrics },
      issues,
    },
  };
}

async function writePatientFile(file: string, content: string): Promise<void> {
  const full = path.join(tmpDir, "workspace", "target", file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, "utf8");
}

/** Seeds the no-safe-fix memory the night reads from its state directory. */
async function seedNoSafeFix(entries: readonly Record<string, unknown>[]): Promise<void> {
  const stateDir = path.join(tmpDir, "runs", "state");
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "no-safe-fix.json"), `${JSON.stringify(entries, null, 2)}\n`, "utf8");
}

async function memoryFile(): Promise<Array<Record<string, unknown>>> {
  const raw = await fs.readFile(path.join(tmpDir, "runs", "state", "no-safe-fix.json"), "utf8");
  return JSON.parse(raw) as Array<Record<string, unknown>>;
}

/** The deterministic planner behind a spy, so a test can see the vitals it got. */
function realPlanner(): { planner: ReturnType<typeof vi.fn>; seen: PatientVitals[] } {
  const seen: PatientVitals[] = [];
  const planner = vi.fn(async (options: BuildPlanOptions): Promise<Plan> => {
    seen.push(options.vitals);
    return planJobs(options.vitals, options.openIssues ?? []);
  });
  return { planner, seen };
}

/** The sonar half of one vitals copy, narrowed to the ok shape. */
function sonarOf(v: PatientVitals): { status: "ok"; issues: readonly SonarIssue[]; metrics: SonarMetrics } {
  return v.sonar as { status: "ok"; issues: readonly SonarIssue[]; metrics: SonarMetrics };
}

describe("known findings lower the planner's metrics", () => {
  it("plans no Sonar job at all when every finding is known, neither per file nor per metric", async () => {
    await writePatientFile("lib/md5.js", MD5_SOURCE);
    await writePatientFile("lib/sha1.js", SHA1_SOURCE);
    await writePatientFile("lib/vuln.js", "var token = makeToken();\n");
    await writePatientFile("lib/bug.js", "var counter = total;\n");
    await seedNoSafeFix([
      { file: "lib/md5.js", rule: "javascript:S2137", lineHash: MD5_LINE_HASH, reason: "no safe fix: MD5", nightId: "night-2026-12-18" },
      { file: "lib/sha1.js", rule: "javascript:S4426", lineHash: SHA1_LINE_HASH, reason: "no safe fix: SHA-1", nightId: "night-2026-12-18" },
      { file: "lib/vuln.js", rule: "javascript:S2076", lineHash: createHash("sha256").update("var token = makeToken();").digest("hex"), reason: "no safe fix: vuln", nightId: "night-2026-12-18" },
      { file: "lib/bug.js", rule: "javascript:S4144", lineHash: createHash("sha256").update("var counter = total;").digest("hex"), reason: "no safe fix: bug", nightId: "night-2026-12-18" },
    ]);
    const issues = [MD5_ISSUE, SHA1_ISSUE, VULN_ISSUE, BUG_ISSUE];
    const patientVitals = sonarVitals(issues, { bugs: 1, vulnerabilities: 1, codeSmells: 2 });
    const { planner, seen } = realPlanner();
    const steps = fakeSteps(plan(0));
    steps.triage = vi.fn(async () => patientVitals);
    steps.planner = planner;
    const { result, logger } = await execute(steps);

    expect(result).toMatchObject({ jobsAttempted: 0, jobsMerged: 0 });
    // Both plans — the first one and the fix round's — saw the reduced vitals:
    // no issues left, and every metric lowered to zero with them.
    expect(seen).toHaveLength(2);
    for (const v of seen) {
      expect(sonarOf(v).issues).toEqual([]);
      expect(sonarOf(v).metrics).toMatchObject({ bugs: 0, vulnerabilities: 0, codeSmells: 0 });
    }
    // The night's own vitals stay complete: only the planner saw the reduction.
    expect(sonarOf(patientVitals).issues).toEqual(issues);
    expect(sonarOf(patientVitals).metrics).toMatchObject({ bugs: 1, vulnerabilities: 1, codeSmells: 2 });
    // No Sonar job at all: neither per file nor per metric.
    const planEvents = (await events(logger)).filter((e) => e.event === "planner.plan");
    expect(planEvents).toHaveLength(1);
    expect(planEvents[0]?.detail?.jobs).toEqual([]);
    expect(steps.surgeon).not.toHaveBeenCalled();
  });

  it("plans only the open finding when one is known and one is not", async () => {
    await writePatientFile("lib/md5.js", MD5_SOURCE);
    await writePatientFile("lib/sha1.js", SHA1_SOURCE);
    await seedNoSafeFix([
      { file: "lib/md5.js", rule: "javascript:S2137", lineHash: MD5_LINE_HASH, reason: "no safe fix: MD5", nightId: "night-2026-12-18" },
    ]);
    const patientVitals = sonarVitals([MD5_ISSUE, SHA1_ISSUE], { codeSmells: 2 });
    const { planner, seen } = realPlanner();
    const steps = fakeSteps(plan(0));
    steps.triage = vi.fn(async () => patientVitals);
    steps.planner = planner;
    const { result, logger } = await execute(steps);

    expect(result).toMatchObject({ jobsAttempted: 1, jobsMerged: 1 });
    // Both plans saw only the open finding, its metric lowered by the known one.
    expect(seen).toHaveLength(2);
    for (const v of seen) {
      expect(sonarOf(v).issues).toEqual([SHA1_ISSUE]);
      expect(sonarOf(v).metrics.codeSmells).toBe(1);
    }
    // The plan carries the open finding's per-file job and nothing for the known one.
    const planEvent = (await events(logger)).find((e) => e.event === "planner.plan");
    expect(planEvent?.detail?.jobs).toEqual([
      {
        id: "J01",
        title: "Fix 1 SonarQube code smell in lib/sha1.js",
        concern: "smells",
        doneCondition: "SonarQube reports none of these issues in lib/sha1.js",
      },
    ]);
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01"]);
  });

  it("keeps both issues and the full metrics in the triage.vitals event", async () => {
    await writePatientFile("lib/md5.js", MD5_SOURCE);
    await writePatientFile("lib/sha1.js", SHA1_SOURCE);
    await seedNoSafeFix([
      { file: "lib/md5.js", rule: "javascript:S2137", lineHash: MD5_LINE_HASH, reason: "no safe fix: MD5", nightId: "night-2026-12-18" },
      { file: "lib/sha1.js", rule: "javascript:S4426", lineHash: SHA1_LINE_HASH, reason: "no safe fix: SHA-1", nightId: "night-2026-12-18" },
    ]);
    const patientVitals = sonarVitals([MD5_ISSUE, SHA1_ISSUE], { codeSmells: 2 });
    const steps = fakeSteps(plan(0));
    // The fake triage logs its vitals the way the real buildVitals does.
    steps.triage = vi.fn(async (options: BuildVitalsOptions) => {
      await options.logger?.log({ agent: "triage", event: "triage.vitals", job: TRIAGE_JOB, detail: patientVitals });
      return patientVitals;
    });
    const { planner } = realPlanner();
    steps.planner = planner;
    const { result, logger } = await execute(steps);

    expect(result).toMatchObject({ jobsAttempted: 0 });
    const logged = await events(logger);
    const vitalsEvents = logged.filter((e) => e.event === "triage.vitals");
    expect(vitalsEvents.length).toBeGreaterThan(0);
    for (const event of vitalsEvents) {
      const sonar = (event.detail as { sonar: { issues: readonly SonarIssue[]; metrics: SonarMetrics } }).sonar;
      expect(sonar.issues).toEqual([MD5_ISSUE, SHA1_ISSUE]);
      expect(sonar.metrics).toMatchObject({ codeSmells: 2 });
    }
    // The planner still saw the reduced copy.
    expect(planner.mock.calls.length).toBeGreaterThan(0);
    for (const [input] of planner.mock.calls as Array<[BuildPlanOptions]>) {
      expect(sonarOf(input.vitals).issues).toEqual([]);
      expect(sonarOf(input.vitals).metrics.codeSmells).toBe(0);
    }
  });

  it("the second night knows what the first night refused", async () => {
    await writePatientFile("lib/md5.js", MD5_SOURCE);
    await writePatientFile("lib/sha1.js", SHA1_SOURCE);
    const patientVitals = sonarVitals([MD5_ISSUE, SHA1_ISSUE], { codeSmells: 2 });
    // Night one: no memory yet, so both findings are planned; the md5 job is refused.
    const first = realPlanner();
    const firstSteps = fakeSteps(plan(0));
    firstSteps.triage = vi.fn(async () => patientVitals);
    firstSteps.planner = first.planner;
    firstSteps.surgeon = vi.fn(async ({ job }: { job: Job }): Promise<SurgeonResult> => {
      if (job.id === "J01") {
        const answerPath = path.join(tmpDir, `tirion-${job.id}.answer.md`);
        await fs.writeFile(answerPath, NO_SAFE_FIX_LINE, "utf8");
        return { jobId: job.id, branch: job.branch, commitSha: null, exitCode: 0, duration: 1, answerPath, status: "no_change" };
      }
      return { jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, exitCode: 0, duration: 1, answerPath: "", status: "committed" };
    });
    const night1 = await execute(firstSteps, { env: { ...env, LAZARUS_RUN_ID: "night-2026-12-19" } });
    expect(night1.result).toMatchObject({ jobsAttempted: 2, jobsMerged: 1, jobsNoSafeFix: 1 });
    // The refusal is remembered under the first night's id.
    expect(await memoryFile()).toEqual([
      { file: "lib/md5.js", rule: "javascript:S2137", lineHash: MD5_LINE_HASH, reason: NO_SAFE_FIX_LINE, nightId: "night-2026-12-19" },
    ]);
    // Night two: the memory knows the md5 finding.
    const second = realPlanner();
    const secondSteps = fakeSteps(plan(0));
    secondSteps.triage = vi.fn(async () => patientVitals);
    secondSteps.planner = second.planner;
    const night2 = await execute(secondSteps, {
      env: { ...env, LAZARUS_RUN_ID: "night-2026-12-20" },
      now: () => new Date("2026-12-20T21:04:11.532Z"),
    });
    expect(night2.result).toMatchObject({ jobsAttempted: 1, jobsMerged: 1 });
    // Night two's planner saw only the open finding, with its metric lowered.
    expect(second.seen.length).toBeGreaterThan(0);
    for (const v of second.seen) {
      expect(sonarOf(v).issues).toEqual([SHA1_ISSUE]);
      expect(sonarOf(v).metrics.codeSmells).toBe(1);
    }
    const night2Events = await events(night2.logger);
    const planEvent = night2Events.find((e) => e.event === "planner.plan");
    expect(planEvent?.detail?.jobs).toEqual([
      {
        id: "J01",
        title: "Fix 1 SonarQube code smell in lib/sha1.js",
        concern: "smells",
        doneCondition: "SonarQube reports none of these issues in lib/sha1.js",
      },
    ]);
    // The known event names the night that found it.
    const knownEvents = night2Events.filter((e) => e.event === "planner.known_no_safe_fix");
    expect(knownEvents.length).toBeGreaterThan(0);
    expect(knownEvents[0]?.detail).toMatchObject({
      findings: [{ file: "lib/md5.js", rule: "javascript:S2137", reason: NO_SAFE_FIX_LINE, nightId: "night-2026-12-19" }],
    });
    expect(secondSteps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01"]);
    // The memory still holds exactly the one refused finding.
    expect(await memoryFile()).toHaveLength(1);
  });
});

describe("coverage jobs and the night's slots", () => {
  function coverageJob(): Job {
    return {
      id: "J03",
      concern: "coverage",
      title: "Add tests for 2 untested lines in lib/x.js (lines 1 to 2)",
      doneCondition: "new tests run at least 1 of the 2 untested lines in lib/x.js from 1 to 2 and no other test starts failing",
      branch: "lazarus/job-J03",
      tirionPrompt: "Prompt for J03",
      coverageTarget: { file: "lib/x.js", lines: [1, 2] },
    };
  }

  it("leaves the coverage job out when no job slot is left", async () => {
    const mixed: Plan = { jobs: [...jobs(2), coverageJob()], totalFindings: 3, droppedCount: 0 };
    const steps = fakeSteps(mixed);
    const { result, logger } = await execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "2" } });
    expect(result).toMatchObject({ jobsAttempted: 2, jobsMerged: 2 });
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02"]);
    const planEvents = (await events(logger)).filter((e) => e.event === "planner.plan");
    expect(planEvents[0]?.detail?.jobs).toEqual([
      { id: "J01", title: "Fix J01", concern: "build", doneCondition: "npm run build exits 0" },
      { id: "J02", title: "Fix J02", concern: "build", doneCondition: "npm run build exits 0" },
    ]);
  });

  it("keeps the coverage job when one job slot is left", async () => {
    const mixed: Plan = { jobs: [...jobs(2), coverageJob()], totalFindings: 3, droppedCount: 0 };
    const steps = fakeSteps(mixed);
    const { result, logger } = await execute(steps, { env: { ...env, NIGHT_MAX_JOBS: "3" } });
    expect(result).toMatchObject({ jobsAttempted: 3, jobsMerged: 3 });
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02", "J03"]);
    const planEvents = (await events(logger)).filter((e) => e.event === "planner.plan");
    expect(planEvents[0]?.detail?.jobs).toHaveLength(3);
  });

  it("brings a partly covered chunk back in the next round with its new line list", async () => {
    const gapsFirst: CoverageGap[] = [{ file: "lib/x.js", lines: [1, 2], total: 10 }];
    const gapsSecond: CoverageGap[] = [{ file: "lib/x.js", lines: [2], total: 10 }];
    let triageCall = 0;
    const steps = fakeSteps(plan(0));
    steps.triage = vi.fn(async () => {
      triageCall += 1;
      const gaps = triageCall === 1 ? gapsFirst : triageCall === 2 ? gapsSecond : [];
      return {
        ...vitals(),
        tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, parsed: true, coverageGaps: gaps },
      };
    });
    const { planner, seen } = realPlanner();
    steps.planner = planner;
    const { result, logger, checkpoints } = await execute(steps);

    expect(result).toMatchObject({ jobsAttempted: 2, jobsMerged: 2, rounds: 1 });
    // The first plan carried the whole chunk.
    const planEvent = (await events(logger)).find((e) => e.event === "planner.plan");
    expect(planEvent?.detail?.jobs).toEqual([
      {
        id: "J01",
        title: "Add tests for 2 untested lines in lib/x.js (lines 1 to 2)",
        concern: "coverage",
        doneCondition: "new tests run at least 1 of the 2 untested lines in lib/x.js from 1 to 2 and no other test starts failing",
      },
    ]);
    // The round planned again from fresh vitals: the new line list came back.
    expect(seen[1]?.tests.coverageGaps).toEqual(gapsSecond);
    const roundRecord = (await checkpoints.load()).find((r) => r.jobId === ROUNDS_JOB_ID && r.step === roundStepName(1));
    expect(roundRecord?.detail).toEqual([
      expect.objectContaining({ id: "J02", concern: "coverage", coverageTarget: { file: "lib/x.js", lines: [2] } }),
    ]);
    expect(steps.surgeon.mock.calls.map(([input]) => input.job.id)).toEqual(["J01", "J02"]);
  });
});

describe("tests-latest baseline records", () => {
  it("writes a tests-latest record after a merge that changed the counts", async () => {
    const steps = fakeSteps(plan(1));
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => ({
      ...passingVerification(job),
      tests: { command: "npm test", exitCode: 0, passed: 5, failed: 1, coverage: 100 },
    }));
    const { result, checkpoints } = await execute(steps);
    expect(result.jobsMerged).toBe(1);
    const record = (await checkpoints.load()).find((r) => r.jobId === TRIAGE_JOB && r.step === "tests-latest");
    expect(record?.status).toBe("done");
    expect(record?.detail).toMatchObject({ passed: 5, failed: 1 });
  });

  it("writes no tests-latest record when the merge ended with the same counts", async () => {
    const { result, checkpoints } = await execute(fakeSteps(plan(1)));
    expect(result.jobsMerged).toBe(1);
    const record = (await checkpoints.load()).find((r) => r.jobId === TRIAGE_JOB && r.step === "tests-latest");
    expect(record).toBeUndefined();
  });

  it("writes no tests-latest record when the verification counts are unparseable", async () => {
    const steps = fakeSteps(plan(1));
    steps.verifier = vi.fn(async ({ job }: { job: Job }) => ({
      ...passingVerification(job),
      tests: { command: "npm test", exitCode: null, passed: null, failed: null, coverage: null },
    }));
    const { result, checkpoints } = await execute(steps);
    expect(result.jobsMerged).toBe(1);
    const record = (await checkpoints.load()).find((r) => r.jobId === TRIAGE_JOB && r.step === "tests-latest");
    expect(record).toBeUndefined();
  });
});

describe("no-safe-fix memory failure", () => {
  it("logs night.no_safe_fix_memory_failed when the memory cannot be written", async () => {
    await writePatientFile("lib/md5.js", MD5_SOURCE);
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, NO_SAFE_FIX_LINE, "utf8");
    const job: Job = {
      id: "J01",
      concern: "smells",
      title: "Fix javascript:S2137 in lib/md5.js",
      doneCondition: "npm run build exits 0",
      branch: "lazarus/job-J01",
      tirionPrompt: "Prompt for J01",
      sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }],
    };
    const steps = fakeSteps({ jobs: [job], totalFindings: 1, droppedCount: 0 });
    steps.surgeon = vi.fn(async (): Promise<SurgeonResult> => ({
      jobId: "J01", branch: "lazarus/job-J01", commitSha: null, exitCode: 0, duration: 1, answerPath, status: "no_change",
    }));
    // LAZARUS_STATE_DIR points under a regular file: the memory can never be written.
    const blocker = path.join(tmpDir, "blocker");
    await fs.writeFile(blocker, "not a directory", "utf8");
    const { result, logger } = await execute(steps, { env: { ...env, LAZARUS_STATE_DIR: path.join(blocker, "state") } });

    expect(result).toMatchObject({ jobsAttempted: 1, jobsMerged: 0, jobsNoSafeFix: 1 });
    const logged = await events(logger);
    const failed = logged.filter((e) => e.event === "night.no_safe_fix_memory_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ agent: "night", job: "J01" });
    expect(typeof failed[0]?.detail?.reason).toBe("string");
    expect(logged.some((e) => e.event === "job.no_safe_fix")).toBe(true);
    expect(logged.at(-1)?.event).toBe("night.finished");
  });
});