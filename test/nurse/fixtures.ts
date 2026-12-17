/**
 * Shared fixtures for the Night Nurse tests: a whole night's JSONL as plain
 * strings, plus small builders. No files, no network — the collector tests
 * write these strings into temp directories themselves.
 */

export const NIGHT_START = "2026-12-19T21:04:11.532Z";

/** A triage.vitals detail, before or after the night's work. */
export function vitalsDetail(options: {
  buildOk: boolean;
  testsPassed: number;
  testsFailed: number;
  auditTotal: { low: number; moderate: number; high: number };
  outdated: number;
  sonarOk: boolean;
  coverage: number;
  bugs: number;
  vulnerabilities: number;
  securityHotspots: number;
  codeSmells: number;
}): Record<string, unknown> {
  const sonar = options.sonarOk
    ? {
        status: "ok",
        metrics: {
          bugs: options.bugs,
          vulnerabilities: options.vulnerabilities,
          codeSmells: options.codeSmells,
          securityHotspots: options.securityHotspots,
          coverage: options.coverage,
        },
      }
    : { status: "missing_config", missing: ["SONAR_TOKEN"] };
  return {
    patient: { repoUrl: "https://github.com/Swastikkkkk/request.git", branch: "master", repoPath: "workspace/target/request" },
    install: { command: "npm ci", exitCode: 0, ok: true },
    build: { command: "npm run build", exitCode: options.buildOk ? 0 : 1, ok: options.buildOk },
    tests: { command: "npm test", exitCode: options.testsFailed === 0 ? 0 : 1, passed: options.testsPassed, failed: options.testsFailed, parsed: true },
    audit: {
      counts: { info: 0, low: options.auditTotal.low, moderate: options.auditTotal.moderate, high: options.auditTotal.high, critical: 0 },
      packages: ["tough-cookie"],
    },
    outdated: { count: options.outdated, names: ["tough-cookie"] },
    sonar,
    recordedAt: NIGHT_START,
  };
}

/** One JSONL line. */
export function line(ts: string, agent: string, event: string, rest: Record<string, unknown> = {}): string {
  return JSON.stringify({ ts, agent, event, ...rest });
}

export const BEFORE_VITALS = vitalsDetail({
  buildOk: false,
  testsPassed: 0,
  testsFailed: 12,
  auditTotal: { low: 1, moderate: 2, high: 2 },
  outdated: 7,
  sonarOk: true,
  coverage: 12,
  bugs: 3,
  vulnerabilities: 4,
  securityHotspots: 6,
  codeSmells: 48,
});

export const AFTER_VITALS = vitalsDetail({
  buildOk: true,
  testsPassed: 40,
  testsFailed: 0,
  auditTotal: { low: 1, moderate: 0, high: 0 },
  outdated: 2,
  sonarOk: true,
  coverage: 91,
  bugs: 1,
  vulnerabilities: 0,
  securityHotspots: 2,
  codeSmells: 30,
});

/**
 * A full night: two restarts survived, one merged job (J01), one rejected
 * then needs-human job (J02), one timed-out Tirion session (J03), and a
 * second triage after the last merge. J04 exists only in the checkpoint
 * state, so its merge is provable from there.
 */
export function nightJsonl(options: { scriptTitle?: string; withFinish?: boolean } = {}): string {
  const t = (offsetSeconds: number): string =>
    new Date(Date.parse(NIGHT_START) + offsetSeconds * 1000).toISOString();
  const title = options.scriptTitle ?? "Replace tough-cookie 2.x";
  const lines = [
    line(t(0), "night", "night.started", {
      detail: { patientPath: "workspace/target/request", targetBranch: "master", runId: "night-2026-12-19" },
    }),
    line(t(1), "night", "night.resumed", {
      detail: { message: "resumed at job 3 of 60, 5 steps skipped", job: 3, totalJobs: 60, stepsSkipped: 5 },
    }),
    line(t(2), "night", "night.resumed", {
      detail: { message: "resumed at job 4 of 60, 9 steps skipped", job: 4, totalJobs: 60, stepsSkipped: 9 },
    }),
    line(t(3), "triage", "triage.vitals", { job: "triage", detail: BEFORE_VITALS }),
    line(t(4), "planner", "plan.ready", { job: "planner", detail: { jobCount: 4, totalFindings: 9, droppedCount: 2 } }),
    line(t(5), "night", "job.started", { job: "J01", detail: { title, branch: "lazarus/job-J01" } }),
    line(t(6), "surgeon", "surgeon.started", { job: "J01", detail: { branch: "lazarus/job-J01", worktreePath: "workspace/worktrees/J01", doneCondition: "npm audit reports no advisories for tough-cookie" } }),
    line(t(7), "surgeon", "tirion.finished", { job: "J01", detail: { exitCode: 0, duration: 65_000, timedOut: false, promptedForInput: false } }),
    line(t(8), "verifier", "tests.result", { job: "J01", detail: { jobId: "J01", commitSha: "5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90", status: "passed", passed: true, build: { command: "npm run build", exitCode: 0, ok: true }, tests: { command: "npm test", exitCode: 0, passed: 38, failed: 0, coverage: 90 }, coverage: 90, doneCondition: { passed: true, reasons: [] }, reasons: [] } }),
    line(t(9), "gate", "gate.result", {
      job: "J01",
      detail: {
        jobId: "J01",
        branch: "lazarus/job-J01",
        status: "OK",
        projectStatus: "OK",
        passed: true,
        conditions: [
          { status: "OK", metricKey: "new_coverage", metricName: "Coverage on New Code", comparator: "GT", actualValue: "83.3", errorThreshold: "80.0" },
          { status: "OK", metricKey: "new_bugs", metricName: "Bugs on New Code", comparator: "EQ", actualValue: "0", errorThreshold: "0" },
        ],
        failingConditions: [],
        analysisUrl: "https://sonarcloud.io/dashboard?id=Swastikkkkk_request&branch=lazarus%2Fjob-J01",
        reasons: [],
      },
    }),
    line(t(10), "merge", "job.merged", {
      job: "J01",
      detail: { jobId: "J01", branch: "lazarus/job-J01", commitSha: "5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90", status: "merged", passed: true, merged: true, alreadyMerged: false, pushed: true, reasons: [] },
    }),
    line(t(11), "night", "job.started", { job: "J02", detail: { title: "Update form-data to the latest version", branch: "lazarus/job-J02" } }),
    line(t(12), "verifier", "tests.result", { job: "J02", detail: { jobId: "J02", commitSha: "aaaabbbbccccddddeeeeffff0000111122223333", status: "failed", passed: false, build: { command: "npm run build", exitCode: 0, ok: true }, tests: { command: "npm test", exitCode: 1, passed: 30, failed: 3, coverage: 55 }, coverage: 55, doneCondition: { passed: false, reasons: ["npm outdated no longer lists form-data"] }, reasons: ["tests failed: 3 failed", "coverage 55% is below 80%"] } }),
    line(t(13), "verifier", "job.rejected", { job: "J02", detail: { stage: "verification", reasons: ["tests failed: 3 failed", "coverage 55% is below 80%"] } }),
    line(t(14), "night", "job.needs_human", { job: "J02", detail: { attempts: 2, reasons: ["tests failed: 3 failed", "coverage 55% is below 80%"] } }),
    line(t(15), "night", "job.started", { job: "J03", detail: { title: "Review security hotspot on lib/copy.js", branch: "lazarus/job-J03" } }),
    line(t(16), "surgeon", "tirion.finished", { job: "J03", detail: { exitCode: 1, duration: 5_400_000, timedOut: true, promptedForInput: false } }),
    line(t(17), "night", "job.started", { job: "J05", detail: { title: "Add tests for the merge path", branch: "lazarus/job-J05" } }),
    line(t(18), "gate", "gate.result", {
      job: "J05",
      detail: {
        jobId: "J05",
        branch: "lazarus/job-J05",
        status: "ERROR",
        projectStatus: "ERROR",
        passed: false,
        conditions: [],
        failingConditions: [{ status: "ERROR", metricName: "Coverage", metricKey: "new_coverage", comparator: "LT", actual: "55.0", expected: "80.0" }],
        analysisUrl: null,
        reasons: ["coverage on new code is below 80%"],
      },
    }),
    line(t(19), "triage", "triage.vitals", { job: "triage", detail: AFTER_VITALS }),
  ];
  if (options.withFinish !== false) {
    lines.push(
      line(t(20), "night", "night.finished", {
        detail: { reason: "NIGHT_MAX_HOURS", jobsAttempted: 4, jobsMerged: 2, jobsNeedsHuman: 1, jobsSkipped: 0, runStamp: "2026-12-19T21-04-11Z" },
      }),
    );
  }
  return `${lines.join("\n")}\n`;
}

/** Omega's FileSubagentSessionStore file: a JSON array of session records. */
export function sessionStoreJson(): string {
  return JSON.stringify([
    {
      id: "sess-0J01-first-attempt",
      task: "Fix J01",
      profileId: "surgeon",
      status: "failed",
      createdAt: "2026-12-19T21:05:00.000Z",
      metadata: { lazarusJobId: "J01", lazarusAttempt: 1 },
    },
    {
      id: "sess-1J01-retry",
      task: "Fix J01 (retry)",
      profileId: "surgeon",
      status: "succeeded",
      createdAt: "2026-12-19T21:06:00.000Z",
      metadata: { lazarusJobId: "J01", answerPath: "runs/2026-12-19T21-04-11Z/tirion-J01-answer-2.md" },
    },
    {
      id: "sess-2J03-crash",
      task: "Fix J03",
      profileId: "surgeon",
      status: "failed",
      createdAt: "2026-12-19T21:07:00.000Z",
      metadata: { lazarusJobId: "J03" },
    },
  ]);
}

/** The report environment: repo and Sonar project key, never hardcoded here. */
export function nurseEnv(): NodeJS.ProcessEnv {
  return {
    TARGET_REPO_URL: "https://github.com/Swastikkkkk/request.git",
    SONAR_PROJECT_KEY_PATIENT: "Swastikkkkk_request",
  };
}
