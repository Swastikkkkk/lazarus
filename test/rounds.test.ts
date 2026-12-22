import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_WATCH_MINUTES,
  ROUNDS_JOB_ID,
  dropAlreadyTried,
  jobBranch,
  nextJobIds,
  normalizeDoneCondition,
  readWatchMinutes,
  roundStepName,
  runFixRounds,
  runWatch,
  type FixRoundsDeps,
  type RoundOutcome,
  type WatchCheck,
  type WatchDeps,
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

/** A job that also carries dependency ids, for the renumbering remap. */
interface JobWithDependsOn extends Job {
  dependsOn?: string[];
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

describe("jobBranch", () => {
  it("names the branch the planner gives a job with that id", () => {
    expect(jobBranch("J03")).toBe("lazarus/job-J03");
    expect(jobBranch("J07")).toBe("lazarus/job-J07");
    expect(jobBranch("J100")).toBe("lazarus/job-J100");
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
    // Renumbering gives each job the next free id, the planner's branch for
    // that id, and renames every reference to the planned id.
    expect(mocks.saveRound).toHaveBeenCalledWith(1, [
      {
        ...makeJob("J01", "npm test exits 0"),
        id: "J15",
        title: "Fix J15",
        branch: "lazarus/job-J15",
        tirionPrompt: "Prompt for J15",
      },
      {
        ...makeJob("J03", "npm audit reports no advisories"),
        id: "J16",
        title: "Fix J16",
        branch: "lazarus/job-J16",
        tirionPrompt: "Prompt for J16",
      },
    ]);
    expect(mocks.runJob.mock.calls.map(([job]) => job.id)).toEqual(["J15", "J16"]);
    expect(mocks.secondPass).toHaveBeenCalledTimes(1);
    expect(mocks.log).toHaveBeenCalledWith("night.round.started", { round: 1, jobs: ["J15", "J16"] });
    expect(mocks.log).toHaveBeenCalledWith("night.round.finished", { round: 1, merged: 1, needsHuman: 1, noSafeFix: 0 });
  });

  it("gives a renumbered job the planner's branch for its new id", async () => {
    const { deps, mocks } = makeDeps();
    let room = true;
    mocks.hasRoomForTry.mockImplementation(() => room);
    // The night already used J01 to J06, so the planned J03 becomes J07 and
    // must run on the branch the planner gives J07, not the one it came with.
    mocks.plan.mockResolvedValue({ jobs: [makeJob("J03")] });
    mocks.existingIds.mockReturnValue(["J01", "J02", "J03", "J04", "J05", "J06"]);
    mocks.outcome.mockImplementation((): RoundOutcome => {
      room = false;
      return { merged: 1, needsHuman: 0, noSafeFix: 0 };
    });

    await runFixRounds(deps);

    expect(mocks.saveRound).toHaveBeenCalledWith(1, [
      {
        ...makeJob("J03"),
        id: "J07",
        title: "Fix J07",
        branch: "lazarus/job-J07",
        tirionPrompt: "Prompt for J07",
      },
    ]);
    expect(mocks.runJob.mock.calls.map(([job]) => job.branch)).toEqual(["lazarus/job-J07"]);
  });

  it("renames every reference to a renumbered job id, dependsOn included", async () => {
    const { deps, mocks } = makeDeps();
    let room = true;
    mocks.hasRoomForTry.mockImplementation(() => room);
    const dependent: JobWithDependsOn = {
      ...makeJob("J01", "npm test exits 0"),
      dependsOn: ["J03"],
      sonarIssues: [
        { file: "src/uuid.ts", rule: "typescript:S1234", line: 12 },
        { file: "src/request.js", rule: "javascript:S6666", line: null },
      ],
    };
    mocks.plan.mockResolvedValue({ jobs: [makeJob("J03"), dependent] });
    mocks.existingIds.mockReturnValue(["J06"]);
    mocks.outcome.mockImplementation((): RoundOutcome => {
      room = false;
      return { merged: 0, needsHuman: 0, noSafeFix: 0 };
    });

    await runFixRounds(deps);

    // J03 becomes J07 and J01 becomes J08, so the dependency and every text
    // reference move to the new ids; the sonar findings pass through as they are.
    expect(mocks.saveRound).toHaveBeenCalledWith(1, [
      {
        ...makeJob("J03"),
        id: "J07",
        title: "Fix J07",
        branch: "lazarus/job-J07",
        tirionPrompt: "Prompt for J07",
      },
      {
        ...dependent,
        id: "J08",
        title: "Fix J08",
        branch: "lazarus/job-J08",
        tirionPrompt: "Prompt for J08",
        dependsOn: ["J07"],
      },
    ]);
  });

  it("never collides the new ids and branches with the night's earlier jobs", async () => {
    const { deps, mocks } = makeDeps();
    let room = true;
    mocks.hasRoomForTry.mockImplementation(() => room);
    const earlier = [
      makeJob("J01"),
      makeJob("J02"),
      makeJob("J03"),
      makeJob("J04"),
      makeJob("J05"),
      makeJob("J06"),
    ];
    mocks.existingIds.mockReturnValue(earlier.map((job) => job.id));
    mocks.plan.mockResolvedValue({ jobs: [makeJob("J01"), makeJob("J02")] });
    mocks.outcome.mockImplementation((): RoundOutcome => {
      room = false;
      return { merged: 2, needsHuman: 0, noSafeFix: 0 };
    });

    await runFixRounds(deps);

    const saved = mocks.saveRound.mock.calls[0]![1];
    const savedIds = saved.map((job) => job.id);
    const savedBranches = saved.map((job) => job.branch);
    expect(savedIds).toEqual(["J07", "J08"]);
    expect(savedBranches).toEqual(["lazarus/job-J07", "lazarus/job-J08"]);
    const serialized = JSON.stringify(saved);
    for (const job of earlier) {
      expect(savedIds).not.toContain(job.id);
      expect(savedBranches).not.toContain(job.branch);
      // Nothing in a renumbered job may still name the planner's original id.
      expect(serialized).not.toContain(job.id);
    }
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

function checkFixture(overrides: Partial<WatchCheck> = {}): WatchCheck {
  return { auditTotal: 0, sonarIssues: 0, upstreamHead: "abc1234", ...overrides };
}

function makeWatchDeps(overrides: Partial<WatchDeps> = {}): { deps: WatchDeps; mocks: WatchDepsMocks } {
  const hasRoomForWatch = vi.fn((): boolean => true);
  const sleep = vi.fn(async (_ms: number): Promise<void> => {});
  const check = vi.fn(async (): Promise<WatchCheck> => checkFixture());
  const fixRound = vi.fn(async (): Promise<{ newJobs: number }> => ({ newJobs: 0 }));
  const log = vi.fn(async (_event: string, _detail?: unknown): Promise<void> => {});
  const minutesLeft = vi.fn((): number => 120);
  const mocks = { hasRoomForWatch, sleep, check, fixRound, log, minutesLeft };
  return { deps: { ...mocks, waitMinutes: 20, ...overrides }, mocks };
}

type WatchDepsMocks = ReturnType<typeof makeWatchDeps>["mocks"];

/** Lets the first <count> room checks say yes, then no, one call per loop turn. */
function roomFor(count: number): () => boolean {
  let calls = 0;
  return (): boolean => {
    calls += 1;
    return calls <= count;
  };
}

describe("runWatch", () => {
  it("repeats quiet watches until there is no room and returns the count", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(3));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 3, changes: 0 });
    // The baseline plus one check per watch, all quiet.
    expect(mocks.check).toHaveBeenCalledTimes(4);
    expect(mocks.sleep).toHaveBeenCalledTimes(3);
    expect(mocks.sleep).toHaveBeenCalledWith(20 * 60 * 1000);
    expect(mocks.fixRound).not.toHaveBeenCalled();
    expect(mocks.log).toHaveBeenCalledWith("night.watch", {
      watch: 1,
      minutesLeft: 120,
      auditTotal: 0,
      sonarIssues: 0,
      upstreamHead: "abc1234",
    });
    const watchLogs = mocks.log.mock.calls.filter(([event]) => event === "night.watch");
    expect(watchLogs).toHaveLength(3);
    expect(watchLogs.map(([, detail]) => (detail as { watch: number }).watch)).toEqual([1, 2, 3]);
  });

  it("runs a fix round once when the audit total goes up and re-baselines", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(2));
    mocks.check
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 5 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 5 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 5 }));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 2, changes: 1 });
    expect(mocks.fixRound).toHaveBeenCalledTimes(1);
    expect(mocks.log).toHaveBeenCalledWith("night.watch.change", {
      watch: 1,
      before: checkFixture({ auditTotal: 0 }),
      after: checkFixture({ auditTotal: 5 }),
    });
    // The re-baselined second watch reports the new audit total.
    expect(mocks.log).toHaveBeenCalledWith("night.watch", {
      watch: 2,
      minutesLeft: 120,
      auditTotal: 5,
      sonarIssues: 0,
      upstreamHead: "abc1234",
    });
    expect(mocks.check).toHaveBeenCalledTimes(4);
  });

  it("runs a fix round when the sonar issue count goes up", async () => {
    const { deps, mocks } = makeWatchDeps({ waitMinutes: 5 });
    mocks.hasRoomForWatch.mockImplementation(roomFor(1));
    mocks.check
      .mockResolvedValueOnce(checkFixture({ sonarIssues: 0 }))
      .mockResolvedValueOnce(checkFixture({ sonarIssues: 2 }))
      .mockResolvedValueOnce(checkFixture({ sonarIssues: 2 }));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 1, changes: 1 });
    expect(mocks.fixRound).toHaveBeenCalledTimes(1);
    expect(mocks.sleep).toHaveBeenCalledWith(5 * 60 * 1000);
  });

  it("runs a fix round when the upstream head changes", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(1));
    mocks.check
      .mockResolvedValueOnce(checkFixture({ upstreamHead: "aaa1111" }))
      .mockResolvedValueOnce(checkFixture({ upstreamHead: "bbb2222" }))
      .mockResolvedValueOnce(checkFixture({ upstreamHead: "bbb2222" }));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 1, changes: 1 });
    expect(mocks.fixRound).toHaveBeenCalledTimes(1);
    expect(mocks.log).toHaveBeenCalledWith("night.watch.change", {
      watch: 1,
      before: checkFixture({ upstreamHead: "aaa1111" }),
      after: checkFixture({ upstreamHead: "bbb2222" }),
    });
  });

  it("does not run a fix round when the counts go down", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(2));
    mocks.check
      .mockResolvedValueOnce(checkFixture({ auditTotal: 5, sonarIssues: 3 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 2, sonarIssues: 1 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 2, sonarIssues: 1 }));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 2, changes: 0 });
    expect(mocks.fixRound).not.toHaveBeenCalled();
    // The lower counts become the new baseline for the next watch.
    expect(mocks.log).toHaveBeenCalledWith("night.watch", {
      watch: 2,
      minutesLeft: 120,
      auditTotal: 2,
      sonarIssues: 1,
      upstreamHead: "abc1234",
    });
  });

  it("logs night.watch.failed and continues with the last good baseline when a check throws", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(3));
    mocks.check
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }))
      .mockRejectedValueOnce(new Error("audit timed out"))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 3, changes: 0 });
    expect(mocks.log).toHaveBeenCalledWith("night.watch.failed", {
      watch: 1,
      reason: "audit timed out",
    });
    expect(mocks.fixRound).not.toHaveBeenCalled();
    // The failed watch keeps the last good baseline for the watches after it.
    const watchLogs = mocks.log.mock.calls.filter(([event]) => event === "night.watch");
    expect(watchLogs).toHaveLength(3);
    expect(watchLogs[2][1]).toMatchObject({ watch: 3, auditTotal: 0 });
  });

  it("logs the reason of a check that rejects without an Error", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(1));
    mocks.check.mockResolvedValueOnce(checkFixture()).mockRejectedValueOnce("audit exploded");

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 1, changes: 0 });
    expect(mocks.log).toHaveBeenCalledWith("night.watch.failed", {
      watch: 1,
      reason: "audit exploded",
    });
  });

  it("keeps the last good baseline when the re-check after a change throws", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(2));
    mocks.check
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 5 }))
      .mockRejectedValueOnce(new Error("sonar unreachable"))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 5 }));

    const result = await runWatch(deps);

    // The change ran a fix round; the failed re-check keeps the pre-change
    // baseline, so the second watch still sees the increase and retries.
    expect(result).toEqual({ watches: 2, changes: 2 });
    expect(mocks.fixRound).toHaveBeenCalledTimes(2);
    expect(mocks.log).toHaveBeenCalledWith("night.watch.failed", {
      watch: 1,
      reason: "sonar unreachable",
    });
    expect(mocks.log).toHaveBeenCalledWith("night.watch", {
      watch: 2,
      minutesLeft: 120,
      auditTotal: 0,
      sonarIssues: 0,
      upstreamHead: "abc1234",
    });
  });

  it("retries the first check after a failure and keeps watching", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(2));
    mocks.check
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }))
      .mockResolvedValueOnce(checkFixture({ auditTotal: 0 }));

    const result = await runWatch(deps);

    // The failed first check logs watch 0, waits and retries; the good second
    // check becomes the baseline and the watch goes on as usual.
    expect(result).toEqual({ watches: 1, changes: 0 });
    expect(mocks.log).toHaveBeenCalledWith("night.watch.failed", {
      watch: 0,
      reason: "network down",
    });
    expect(mocks.check).toHaveBeenCalledTimes(3);
    expect(mocks.sleep).toHaveBeenCalledTimes(2);
    expect(mocks.sleep).toHaveBeenCalledWith(20 * 60 * 1000);
    expect(mocks.log).toHaveBeenCalledWith("night.watch", {
      watch: 1,
      minutesLeft: 120,
      auditTotal: 0,
      sonarIssues: 0,
      upstreamHead: "abc1234",
    });
  });

  it("keeps retrying the first check until there is no room left", async () => {
    const { deps, mocks } = makeWatchDeps({ waitMinutes: 5 });
    mocks.hasRoomForWatch.mockImplementation(roomFor(2));
    mocks.check.mockRejectedValue(new Error("network down"));

    const result = await runWatch(deps);

    // Every failed first check logs watch 0 and waits waitMinutes, until the
    // room check says no and the watch returns with no watches taken.
    expect(result).toEqual({ watches: 0, changes: 0 });
    expect(mocks.check).toHaveBeenCalledTimes(3);
    expect(mocks.sleep).toHaveBeenCalledTimes(2);
    expect(mocks.sleep).toHaveBeenCalledWith(5 * 60 * 1000);
    const failed = mocks.log.mock.calls.filter(([event]) => event === "night.watch.failed");
    expect(failed).toHaveLength(3);
    for (const [, detail] of failed) {
      expect(detail).toEqual({ watch: 0, reason: "network down" });
    }
    const watchLogs = mocks.log.mock.calls.filter(([event]) => event === "night.watch");
    expect(watchLogs).toHaveLength(0);
    expect(mocks.fixRound).not.toHaveBeenCalled();
  });

  it("goes on as today when the first check is good", async () => {
    const { deps, mocks } = makeWatchDeps();
    mocks.hasRoomForWatch.mockImplementation(roomFor(2));

    const result = await runWatch(deps);

    expect(result).toEqual({ watches: 2, changes: 0 });
    expect(mocks.check).toHaveBeenCalledTimes(3);
    expect(mocks.sleep).toHaveBeenCalledTimes(2);
    expect(mocks.log.mock.calls.filter(([event]) => event === "night.watch.failed")).toHaveLength(0);
    const watchLogs = mocks.log.mock.calls.filter(([event]) => event === "night.watch");
    expect(watchLogs.map(([, detail]) => (detail as { watch: number }).watch)).toEqual([1, 2]);
  });
});

describe("readWatchMinutes", () => {
  it("defaults to 20 minutes when LAZARUS_WATCH_MINUTES is unset or blank", () => {
    expect(DEFAULT_WATCH_MINUTES).toBe(20);
    expect(readWatchMinutes({})).toBe(20);
    expect(readWatchMinutes({ LAZARUS_WATCH_MINUTES: "" })).toBe(20);
    expect(readWatchMinutes({ LAZARUS_WATCH_MINUTES: "   " })).toBe(20);
  });

  it("accepts a positive integer and trims whitespace", () => {
    expect(readWatchMinutes({ LAZARUS_WATCH_MINUTES: "30" })).toBe(30);
    expect(readWatchMinutes({ LAZARUS_WATCH_MINUTES: " 45 " })).toBe(45);
  });

  it("rejects values that are not a positive integer", () => {
    for (const raw of ["0", "-5", "1.5", "abc", "20minutes", "Infinity"]) {
      expect(() => readWatchMinutes({ LAZARUS_WATCH_MINUTES: raw })).toThrow(
        /LAZARUS_WATCH_MINUTES must be a positive integer/,
      );
    }
  });
});