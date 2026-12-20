import { describe, expect, it, vi } from "vitest";
import {
  ROUNDS_JOB_ID,
  dropAlreadyTried,
  nextJobIds,
  normalizeDoneCondition,
  roundStepName,
  runFixRounds,
  type FixRoundsDeps,
  type RoundOutcome,
} from "../src/rounds.js";
import type { Job } from "../src/agents/planner.js";
import type { PatientVitals } from "../src/agents/triage.js";

const NOW = "2026-12-19T21:04:11.532Z";

function makeJob(id: string, doneCondition = "npm run build exits 0"): Job {
  return {
    id,
    concern: "build",
    title: `Fix ${id}`,
    doneCondition,
    branch: `lazarus/job-${id}`,
    tirionPrompt: `Prompt for ${id}`,
  };
}

function vitalsFixture(): PatientVitals {
  return {
    patient: { repoUrl: "https://example.test/patient.git", branch: "main", repoPath: "/workspace/target" },
    install: { command: "npm ci", exitCode: 0, ok: true },
    build: { command: "npm run build", exitCode: 0, ok: true },
    tests: { command: "npm test", exitCode: 0, passed: 1, failed: 0, parsed: true },
    audit: { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] },
    outdated: { count: 0, names: [] },
    sonar: { status: "missing_config", missing: [] },
    recordedAt: NOW,
  };
}

function makeDeps(overrides: Partial<FixRoundsDeps> = {}): { deps: FixRoundsDeps; mocks: DepsMocks } {
  const hasRoomForTry = vi.fn((): boolean => true);
  const underJobCap = vi.fn((): boolean => true);
  const triage = vi.fn((): Promise<PatientVitals> => Promise.resolve(vitalsFixture()));
  const plan = vi.fn((_vitals: PatientVitals): Promise<{ jobs: Job[] }> => Promise.resolve({ jobs: [] }));
  const triedDoneConditions = vi.fn((): Set<string> => new Set<string>());
  const existingIds = vi.fn((): string[] => []);
  const loadRound = vi.fn(async (_round: number): Promise<Job[] | undefined> => undefined);
  const saveRound = vi.fn(async (_round: number, _jobs: Job[]): Promise<void> => {});
  const runJob = vi.fn(async (_job: Job): Promise<void> => {});
  const secondPass = vi.fn(async (_jobs: Job[]): Promise<void> => {});
  const outcome = vi.fn((_jobs: Job[]): RoundOutcome => ({ merged: 0, needsHuman: 0, noSafeFix: 0 }));
  const log = vi.fn(async (_event: string, _detail?: unknown): Promise<void> => {});
  const mocks = {
    hasRoomForTry,
    underJobCap,
    triage,
    plan,
    triedDoneConditions,
    existingIds,
    loadRound,
    saveRound,
    runJob,
    secondPass,
    outcome,
    log,
  };
  return { deps: { ...mocks, startRound: 1, ...overrides }, mocks };
}

type DepsMocks = ReturnType<typeof makeDeps>["mocks"];

describe("normalizeDoneCondition", () => {
  it("trims and lower-cases the condition", () => {
    expect(normalizeDoneCondition("  NPM Run Build Exits 0  ")).toBe("npm run build exits 0");
    expect(normalizeDoneCondition("npm test exits 0")).toBe("npm test exits 0");
    expect(normalizeDoneCondition("   ")).toBe("");
    expect(normalizeDoneCondition("")).toBe("");
  });
});

describe("dropAlreadyTried", () => {
  it("drops the jobs whose normalized done condition is in the set", () => {
    const jobs = [
      makeJob("J01", "npm test exits 0"),
      makeJob("J02", "  NPM RUN BUILD EXITS 0  "),
      makeJob("J03", "npm audit reports no advisories"),
    ];
    const kept = dropAlreadyTried(jobs, new Set(["npm test exits 0", "npm run build exits 0"]));
    expect(kept.map((job) => job.id)).toEqual(["J03"]);
    expect(jobs).toHaveLength(3);
  });

  it("keeps every job when the set is empty", () => {
    const jobs = [makeJob("J01"), makeJob("J02")];
    expect(dropAlreadyTried(jobs, new Set<string>()).map((job) => job.id)).toEqual(["J01", "J02"]);
  });
});

describe("nextJobIds", () => {
  it("starts at J01 when nothing exists yet", () => {
    expect(nextJobIds([], 2)).toEqual(["J01", "J02"]);
  });

  it("continues past J09 into two digits", () => {
    const existing = Array.from({ length: 9 }, (_, index) => `J${String(index + 1).padStart(2, "0")}`);
    expect(nextJobIds(existing, 3)).toEqual(["J10", "J11", "J12"]);
  });

  it("continues past J14 without reusing an id", () => {
    const ids = nextJobIds(["J09", "J14"], 2);
    expect(ids).toEqual(["J15", "J16"]);
    expect(ids.some((id) => id === "J09" || id === "J14")).toBe(false);
  });

  it("returns nothing for a count of zero and ignores non-J ids", () => {
    expect(nextJobIds(["J05"], 0)).toEqual([]);
    expect(nextJobIds(["planner", "rounds", "J07"], 1)).toEqual(["J08"]);
  });
});

describe("roundPlanCheckpoint helpers", () => {
  it("names the step round-<n> under the rounds jobId", () => {
    expect(ROUNDS_JOB_ID).toBe("rounds");
    expect(roundStepName(1)).toBe("round-1");
    expect(roundStepName(12)).toBe("round-12");
  });
});

describe("runFixRounds", () => {
  it("plans new jobs, drops the already-tried one and renumbers past the highest id", async () => {
    const { deps, mocks } = makeDeps();
    let room = true;
    mocks.hasRoomForTry.mockImplementation(() => room);
    mocks.plan.mockResolvedValue({
      jobs: [
        makeJob("J01", "npm test exits 0"),
        makeJob("J02", "npm run build exits 0"),
        makeJob("J03", "npm audit reports no advisories"),
      ],
    });
    mocks.triedDoneConditions.mockReturnValue(new Set(["npm run build exits 0"]));
    mocks.existingIds.mockReturnValue(["J07", "J14"]);
    // The night runs out of room once the first round is counted, so the
    // loop stops instead of planning the same plan forever.
    mocks.outcome.mockImplementation((): RoundOutcome => {
      room = false;
      return { merged: 1, needsHuman: 1, noSafeFix: 0 };
    });

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 1 });
    expect(mocks.triage).toHaveBeenCalledTimes(1);
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    // Renumbering gives each job the next free id and keeps every other field.
    expect(mocks.saveRound).toHaveBeenCalledWith(1, [
      { ...makeJob("J01", "npm test exits 0"), id: "J15" },
      { ...makeJob("J03", "npm audit reports no advisories"), id: "J16" },
    ]);
    expect(mocks.runJob.mock.calls.map(([job]) => job.id)).toEqual(["J15", "J16"]);
    expect(mocks.secondPass).toHaveBeenCalledTimes(1);
    expect(mocks.log).toHaveBeenCalledWith("night.round.started", { round: 1, jobs: ["J15", "J16"] });
    expect(mocks.log).toHaveBeenCalledWith("night.round.finished", { round: 1, merged: 1, needsHuman: 1, noSafeFix: 0 });
  });

  it("logs night.round.none and stops when a round has no jobs left", async () => {
    const { deps, mocks } = makeDeps();
    mocks.plan.mockResolvedValue({ jobs: [makeJob("J01", "npm test exits 0")] });
    mocks.triedDoneConditions.mockReturnValue(new Set(["npm test exits 0"]));

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 0 });
    expect(mocks.saveRound).toHaveBeenCalledWith(1, []);
    expect(mocks.log).toHaveBeenCalledWith("night.round.none", { round: 1 });
    expect(mocks.runJob).not.toHaveBeenCalled();
    expect(mocks.secondPass).not.toHaveBeenCalled();
    expect(mocks.triage).toHaveBeenCalledTimes(1);
  });

  it("stops before planning when there is no room for a try", async () => {
    const { deps, mocks } = makeDeps();
    mocks.hasRoomForTry.mockReturnValue(false);

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 0 });
    expect(mocks.loadRound).not.toHaveBeenCalled();
    expect(mocks.triage).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.log).not.toHaveBeenCalled();
  });

  it("stops before a job when the room runs out after planning", async () => {
    const { deps, mocks } = makeDeps();
    let room = true;
    mocks.hasRoomForTry.mockImplementation(() => room);
    mocks.plan.mockResolvedValue({ jobs: [makeJob("J01", "a"), makeJob("J02", "b")] });
    mocks.saveRound.mockImplementation(async (): Promise<void> => {
      room = false;
    });

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 0 });
    expect(mocks.plan).toHaveBeenCalledTimes(1);
    expect(mocks.runJob).not.toHaveBeenCalled();
    expect(mocks.secondPass).not.toHaveBeenCalled();
  });

  it("stops before planning when the job cap is reached", async () => {
    const { deps, mocks } = makeDeps();
    mocks.underJobCap.mockReturnValue(false);

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 0 });
    expect(mocks.triage).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
  });

  it("stops the round mid-way when the job cap bites between jobs", async () => {
    const { deps, mocks } = makeDeps();
    let underCap = true;
    mocks.underJobCap.mockImplementation(() => underCap);
    mocks.plan.mockResolvedValue({ jobs: [makeJob("J01", "a"), makeJob("J02", "b")] });
    mocks.runJob.mockImplementation(async (job: Job): Promise<void> => {
      if (job.id === "J01") underCap = false;
    });

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 1 });
    expect(mocks.runJob).toHaveBeenCalledTimes(1);
    expect(mocks.secondPass).not.toHaveBeenCalled();
  });

  it("reuses a saved round without calling triage, plan or saveRound", async () => {
    const { deps, mocks } = makeDeps();
    let room = true;
    mocks.hasRoomForTry.mockImplementation(() => room);
    const saved = [makeJob("J03", "npm test exits 0")];
    mocks.loadRound.mockResolvedValue(saved);
    // The second pass ends the night, so the reused round runs exactly once.
    mocks.secondPass.mockImplementation(async (): Promise<void> => {
      room = false;
    });

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 1 });
    expect(mocks.triage).not.toHaveBeenCalled();
    expect(mocks.plan).not.toHaveBeenCalled();
    expect(mocks.saveRound).not.toHaveBeenCalled();
    expect(mocks.existingIds).not.toHaveBeenCalled();
    expect(mocks.runJob).toHaveBeenCalledWith(saved[0]);
    expect(mocks.secondPass).toHaveBeenCalledWith(saved);
  });

  it("returns the number of rounds that ran jobs", async () => {
    const { deps, mocks } = makeDeps();
    mocks.loadRound.mockImplementation(async (round: number): Promise<Job[] | undefined> =>
      round <= 2 ? [makeJob(`J0${round}`)] : undefined,
    );
    mocks.plan.mockResolvedValue({ jobs: [] });

    const result = await runFixRounds(deps);

    expect(result).toEqual({ rounds: 2 });
    expect(mocks.loadRound.mock.calls.map(([round]) => round)).toEqual([1, 2, 3]);
    expect(mocks.triage).toHaveBeenCalledTimes(1);
    expect(mocks.log.mock.calls.filter(([event]) => event === "night.round.started")).toHaveLength(2);
    expect(mocks.log.mock.calls.filter(([event]) => event === "night.round.none")).toHaveLength(1);
  });

  it("starts at the injected startRound", async () => {
    const { deps, mocks } = makeDeps({ startRound: 3 });
    mocks.plan.mockResolvedValue({ jobs: [] });

    await runFixRounds(deps);

    expect(mocks.loadRound).toHaveBeenCalledWith(3);
  });
});