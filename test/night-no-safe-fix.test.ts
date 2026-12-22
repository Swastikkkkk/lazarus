import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runNight, type NightOptions, type NightSteps } from "../src/night.js";
import type { Job, Plan } from "../src/agents/planner.js";
import type { PatientVitals, SonarIssue } from "../src/agents/triage.js";
import type { SurgeonResult } from "../src/agents/surgeon.js";
import type { GateResult, MergeResult } from "../src/agents/gate.js";
import type { VerificationResult } from "../src/agents/verifier.js";
import { JsonlLogger } from "../src/log/jsonl-logger.js";
import { CheckpointStore } from "../src/state/checkpoint-store.js";

let tmpDir: string;
let oldOmegaHome: string | undefined;
const NOW = "2026-12-19T21:04:11.532Z";
const fixedNow = () => new Date(NOW);
const env = { TARGET_REPO_URL: "https://example.test/patient.git", TARGET_BRANCH: "main", LAZARUS_WATCH_MINUTES: "100000" };

const MD5_SOURCE = 'var crypto = require("crypto");\n  var hash = crypto.createHash("md5");\n';
const MD5_LINE_HASH = createHash("sha256").update('var hash = crypto.createHash("md5");').digest("hex");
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

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-night-nsf-"));
  oldOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega");
  await fs.mkdir(path.join(tmpDir, "workspace", "target", "lib"), { recursive: true });
  await fs.writeFile(path.join(tmpDir, "workspace", "target", "lib", "md5.js"), MD5_SOURCE, "utf8");
  await fs.writeFile(path.join(tmpDir, "workspace", "target", "lib", "sha1.js"), "const sha1 = crypto.createHash(\"sha1\");\n", "utf8");
});

afterEach(async () => {
  if (oldOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = oldOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function vitalsWith(issues: readonly SonarIssue[]): PatientVitals {
  return {
    patient: { repoUrl: env.TARGET_REPO_URL, branch: "main", repoPath: path.join(tmpDir, "workspace", "target") },
    install: { command: "npm ci", exitCode: 0, ok: true },
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, parsed: true },
    audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
    outdated: { count: 0, names: [] },
    sonar: {
      status: "ok",
      metrics: { bugs: 0, vulnerabilities: 0, codeSmells: issues.length, securityHotspots: 0, coverage: 100 },
      issues,
    },
    recordedAt: NOW,
  };
}

/** The plan the fake planner returns: one SonarQube job for lib/md5.js. */
function md5JobPlan(): Plan {
  const job: Job = {
    id: "J01",
    concern: "sonar",
    title: "Fix javascript:S2137 in lib/md5.js",
    doneCondition: "npm run build exits 0",
    branch: "lazarus/job-J01",
    tirionPrompt: "Prompt for J01",
    sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }],
  };
  return { jobs: [job], totalFindings: 1, droppedCount: 0 };
}

function emptyPlan(): Plan {
  return { jobs: [], totalFindings: 0, droppedCount: 0 };
}

function fakeSteps(jobPlan: Plan, patientVitals: PatientVitals): NightSteps & {
  surgeon: ReturnType<typeof vi.fn>;
  planner: ReturnType<typeof vi.fn>;
} {
  const surgeon = vi.fn(async ({ job }: { job: Job }): Promise<SurgeonResult> => ({
    jobId: job.id, branch: job.branch, commitSha: null, exitCode: 0, duration: 1,
    answerPath: path.join(tmpDir, `tirion-${job.id}.answer.md`), status: "no_change",
  }));
  const verifier = vi.fn(async ({ job }: { job: Job }): Promise<VerificationResult> => ({
    jobId: job.id, commitSha: `sha-${job.id}`, status: "passed", passed: true,
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, coverage: 100 },
    coverage: 100, doneCondition: { passed: true, reasons: [] }, reasons: [],
  }));
  const gate = vi.fn(async ({ job }: { job: Job }): Promise<GateResult> => ({
    jobId: job.id, branch: job.branch, status: "OK", projectStatus: "OK", passed: true,
    conditions: [], failingConditions: [], analysisUrl: null, reasons: [],
  }));
  const merge = vi.fn(async ({ job }: { job: Job }): Promise<MergeResult> => ({
    jobId: job.id, branch: job.branch, commitSha: `sha-${job.id}`, status: "merged", passed: true,
    merged: true, alreadyMerged: false, pushed: false, reasons: [],
  }));
  return {
    triage: vi.fn(async () => patientVitals),
    planner: vi.fn(async () => jobPlan),
    surgeon,
    verifier,
    gate,
    merge,
  };
}

async function execute(
  steps: Partial<NightSteps>,
  extra: Partial<NightOptions> = {},
): Promise<{ result: Awaited<ReturnType<typeof runNight>>; logger: JsonlLogger; checkpoints: CheckpointStore }> {
  const runsDir = path.join(tmpDir, "runs");
  const now = extra.now ?? fixedNow;
  const logger = new JsonlLogger({ runsDir, now });
  const extraEnv = { ...env, ...extra.env };
  const checkpoints = await CheckpointStore.open({
    statePath: path.join(runsDir, "state", "night.json"),
    runId: "night-2026-12-19",
    now,
    onRecoveryIssue: () => {},
  });
  const result = await runNight({
    env: extraEnv,
    workspaceDir: path.join(tmpDir, "workspace"),
    runsDir,
    runId: "night-2026-12-19",
    now,
    logger,
    checkpoints,
    gitRunner: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    sleep: async () => {},
    steps,
    ...extra,
  });
  return { result, logger, checkpoints };
}

interface LoggedEvent {
  ts?: string;
  agent?: string;
  event: string;
  job?: string;
  detail?: unknown;
}

async function events(logger: JsonlLogger): Promise<LoggedEvent[]> {
  const raw = await fs.readFile(logger.jsonlPath, "utf8");
  return raw
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as LoggedEvent);
}

/** The remembered entries, read straight from the night's state directory. */
async function memoryEntries(): Promise<Array<Record<string, unknown>>> {
  const raw = await fs.readFile(path.join(tmpDir, "runs", "state", "no-safe-fix.json"), "utf8");
  return JSON.parse(raw) as Array<Record<string, unknown>>;
}

async function seedMemory(entries: readonly unknown[]): Promise<void> {
  const stateDir = path.join(tmpDir, "runs", "state");
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "no-safe-fix.json"), `${JSON.stringify(entries, null, 2)}\n`, "utf8");
}

describe("no-safe-fix memory across a night", () => {
  it("remembers a no_safe_fix job's findings and the fix-round plan leaves them out", async () => {
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, NO_SAFE_FIX_LINE, "utf8");
    const patientVitals = vitalsWith([MD5_ISSUE]);
    const steps = fakeSteps(md5JobPlan(), patientVitals);
    const { result, logger } = await execute(steps);

    expect(result).toMatchObject({ jobsAttempted: 1, jobsMerged: 0, jobsNoSafeFix: 1 });
    // The refusal is remembered: one entry, hashed against the patient's line.
    expect(await memoryEntries()).toEqual([
      {
        file: "lib/md5.js",
        rule: "javascript:S2137",
        lineHash: MD5_LINE_HASH,
        reason: NO_SAFE_FIX_LINE,
        nightId: "night-2026-12-19",
      },
    ]);
    // The first plan ran before the memory existed: it saw the full vitals.
    const firstPlanVitals = steps.planner.mock.calls[0]![0] as { vitals: PatientVitals };
    expect(firstPlanVitals.vitals.sonar).toMatchObject({ status: "ok" });
    expect((firstPlanVitals.vitals.sonar as { issues: readonly SonarIssue[] }).issues).toEqual([MD5_ISSUE]);
    // The fix round planned after the refusal: the known finding was taken out.
    const roundPlanVitals = steps.planner.mock.calls[1]![0] as { vitals: PatientVitals };
    expect((roundPlanVitals.vitals.sonar as { issues: readonly SonarIssue[] }).issues).toEqual([]);
    // The vitals the night holds stay complete: only the planner saw the reduction.
    expect((patientVitals.sonar as { issues: readonly SonarIssue[] }).issues).toEqual([MD5_ISSUE]);
    const logged = await events(logger);
    const knownEvents = logged.filter((event) => event.event === "planner.known_no_safe_fix");
    expect(knownEvents).toHaveLength(1);
    expect(knownEvents[0]).toMatchObject({
      agent: "planner",
      detail: {
        findings: [
          { file: "lib/md5.js", rule: "javascript:S2137", reason: NO_SAFE_FIX_LINE, nightId: "night-2026-12-19" },
        ],
      },
    });
    // The round planned nothing new: the refused job's done condition was already tried.
    expect(logged.some((event) => event.event === "night.round.none")).toBe(true);
  });

  it("takes known findings out of the first plan when the memory already holds them", async () => {
    await seedMemory([
      {
        file: "lib/md5.js",
        rule: "javascript:S2137",
        lineHash: MD5_LINE_HASH,
        reason: "no safe fix: MD5 is required by HTTP Digest authentication",
        nightId: "night-2026-12-18",
      },
    ]);
    const patientVitals = vitalsWith([MD5_ISSUE, SHA1_ISSUE]);
    const steps = fakeSteps(emptyPlan(), patientVitals);
    const { result, logger } = await execute(steps);

    expect(result).toMatchObject({ jobsAttempted: 0, jobsMerged: 0 });
    // Both plans — the first one and the fix round's — saw the reduced vitals.
    expect(steps.planner).toHaveBeenCalledTimes(2);
    for (const call of steps.planner.mock.calls) {
      const vitals = call[0] as { vitals: PatientVitals };
      expect((vitals.vitals.sonar as { issues: readonly SonarIssue[] }).issues).toEqual([SHA1_ISSUE]);
    }
    expect((patientVitals.sonar as { issues: readonly SonarIssue[] }).issues).toEqual([MD5_ISSUE, SHA1_ISSUE]);
    const logged = await events(logger);
    const knownEvents = logged.filter((event) => event.event === "planner.known_no_safe_fix");
    expect(knownEvents).toHaveLength(2);
    for (const event of knownEvents) {
      expect(event.detail).toEqual({
        findings: [
          {
            file: "lib/md5.js",
            rule: "javascript:S2137",
            reason: "no safe fix: MD5 is required by HTTP Digest authentication",
            nightId: "night-2026-12-18",
          },
        ],
      });
    }
  });

  it("a memory that cannot be written never fails the night", async () => {
    const answerPath = path.join(tmpDir, "tirion-J01.answer.md");
    await fs.writeFile(answerPath, NO_SAFE_FIX_LINE, "utf8");
    // LAZARUS_STATE_DIR points under a regular file: the memory can never be written.
    const blocker = path.join(tmpDir, "blocker");
    await fs.writeFile(blocker, "not a directory", "utf8");
    const patientVitals = vitalsWith([MD5_ISSUE]);
    const steps = fakeSteps(md5JobPlan(), patientVitals);
    const { result, logger } = await execute(steps, { env: { ...env, LAZARUS_STATE_DIR: path.join(blocker, "state") } });

    expect(result).toMatchObject({ jobsAttempted: 1, jobsNoSafeFix: 1 });
    const logged = await events(logger);
    const failed = logged.filter((event) => event.event === "night.no_safe_fix_memory_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ agent: "night", job: "J01" });
    expect(logged.some((event) => event.event === "job.no_safe_fix")).toBe(true);
    expect(logged.at(-1)?.event).toBe("night.finished");
  });

  it("logs nothing known when the vitals carry no Sonar issues", async () => {
    const patientVitals = vitalsWith([]);
    const steps = fakeSteps(emptyPlan(), patientVitals);
    const { logger } = await execute(steps);
    const logged = await events(logger);
    expect(logged.some((event) => event.event === "planner.known_no_safe_fix")).toBe(false);
  });
});