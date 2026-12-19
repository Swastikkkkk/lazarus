import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildPlan,
  CONCERN_ORDER,
  planJobs,
  planJobsWithModel,
  PLAN_JOB_CAP,
  PLANNER_STEP,
  type OpenIssue,
  type Plan,
} from "../../src/agents/planner.js";
import type { PatientVitals } from "../../src/agents/triage.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-planner-"));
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

/** Nothing wrong with the patient: no findings, so no jobs. */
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
    build: { command: "npm run build", exitCode: 2, ok: false, outputTail: "error TS2304: Cannot find name 'foo'." },
    tests: { command: "npm test", exitCode: 1, passed: 8, failed: 2, parsed: true },
    audit: {
      counts: { info: 0, low: 0, moderate: 1, high: 1, critical: 0 },
      packages: ["tough-cookie", "form-data"],
    },
    outdated: { count: 2, names: ["uuid", "form-data"] },
    sonar: {
      status: "ok",
      metrics: { bugs: 3, vulnerabilities: 1, codeSmells: 104, securityHotspots: 2, coverage: 12.5 },
    },
  };
}

const ISSUES: OpenIssue[] = [
  { number: 17, title: "Request hangs on redirects", summary: "After 10 redirects the agent hangs forever." },
];

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");

/** Helper to create vitals with audit details for testing security seeds. */
function vitalsWithAuditDetails(packages: string[], details: Record<string, { isDirect: boolean; via: string[]; fixAvailable: false | true | { name: string; version: string; isSemVerMajor: boolean } }>): PatientVitals {
  return {
    ...HEALTHY,
    audit: {
      counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
      packages,
      details,
    },
  };
}

interface LoggedEvent {
  event: string;
  agent: string;
  job?: string;
  detail?: Record<string, unknown>;
}

function openLogger(): JsonlLogger {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

function openCheckpoints(): Promise<CheckpointStore> {
  return CheckpointStore.open({
    statePath: path.join(tmpDir, "state", "night.json"),
    runId: "night-test",
    now: FIXED_NOW,
    onRecoveryIssue: () => {},
  });
}

async function readEvents(logger: JsonlLogger): Promise<LoggedEvent[]> {
  await logger.flush();
  const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
  return jsonl
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as LoggedEvent);
}

// -- planJobs -----------------------------------------------------------------

describe("planJobs", () => {
  it("orders the treatment build, tests, security, deps, smells, bugs", () => {
    const plan = planJobs(sickVitals(), ISSUES);

    expect(plan.jobs.map((job) => job.concern)).toEqual([
      "build", // install first: the dependency tree is resolved before build code changes
      "build",
      "tests",
      "security",
      "security",
      "deps",
      "deps",
      "smells",
      "smells",
      "smells",
      "smells",
      "bugs",
    ]);
    expect(plan.totalFindings).toBe(12);
    expect(plan.droppedCount).toBe(0);
  });

  it("repairs the install before the build code (safest first inside a concern)", () => {
    const plan = planJobs(sickVitals());

    expect(plan.jobs[0]).toMatchObject({ concern: "build", title: "Make npm ci exit 0" });
    expect(plan.jobs[1]).toMatchObject({ concern: "build", title: "Make npm run build exit 0" });
  });

  it("sorts packages within a concern, whatever order the vitals listed them in", () => {
    const plan = planJobs(sickVitals());

    const security = plan.jobs.filter((job) => job.concern === "security");
    expect(security.map((job) => job.title)).toEqual([
      "Upgrade form-data to clear its npm audit advisories",
      "Upgrade tough-cookie to clear its npm audit advisories",
    ]);
    const deps = plan.jobs.filter((job) => job.concern === "deps");
    expect(deps.map((job) => job.title)).toEqual([
      "Update form-data to the latest version",
      "Update uuid to the latest version",
    ]);
  });

  it("gives stable ids and branches, and every job exactly one known concern", () => {
    const plan = planJobs(sickVitals(), ISSUES);

    plan.jobs.forEach((job, index) => {
      expect(job.id).toBe(`J${String(index + 1).padStart(2, "0")}`);
      expect(job.branch).toBe(`lazarus/job-${job.id}`);
      expect(CONCERN_ORDER).toContain(job.concern);
    });
    expect(plan.jobs.map((job) => job.id)).toEqual([
      "J01", "J02", "J03", "J04", "J05", "J06", "J07", "J08", "J09", "J10", "J11", "J12",
    ]);
    expect(plan.jobs.at(-1)?.branch).toBe("lazarus/job-J12");
  });

  it("keeps one concern per job and one package per security job", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      audit: {
        counts: { info: 0, low: 1, moderate: 1, high: 1, critical: 0 },
        packages: ["tough-cookie", "form-data", "hoek"],
      },
    };
    const plan = planJobs(vitals);

    const security = plan.jobs.filter((job) => job.concern === "security");
    expect(security).toHaveLength(3);
    expect(security.map((job) => job.doneCondition)).toEqual([
      "npm audit reports no advisories for form-data",
      "npm audit reports no advisories for hoek",
      "npm audit reports no advisories for tough-cookie",
    ]);
    // never two advisories against different packages in one job
    for (const job of security) {
      expect((job.title.match(/Upgrade \S+/) ?? [])[0]).toMatch(/^Upgrade [a-z0-9@/.-]+$/);
    }
  });

  it("security seed for direct dependency uses default title", () => {
    const vitals = vitalsWithAuditDetails(["lodash"], {
      lodash: { isDirect: true, via: [], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false } },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Upgrade lodash to clear its npm audit advisories");
    expect(security?.doneCondition).toBe("npm audit reports no advisories for lodash");
    expect(security?.tirionPrompt).toContain(
      "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.",
    );
  });

  it("security seed for transitive with fixAvailable object names parent upgrade", () => {
    const vitals = vitalsWithAuditDetails(["elliptic"], {
      elliptic: { isDirect: false, via: ["browserify"], fixAvailable: { name: "browserify", version: "17.0.0", isSemVerMajor: true } },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Upgrade browserify to 17.0.0 in package.json, which clears elliptic");
    expect(security?.doneCondition).toBe("npm audit reports no advisories for elliptic");
  });

  it("security seed for transitive with no usable fix suggests overrides", () => {
    const vitals = vitalsWithAuditDetails(["browserify"], {
      browserify: { isDirect: false, via: [], fixAvailable: false },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Add an npm overrides entry in package.json that pins browserify to the lowest version that clears the advisories, then install");
    expect(security?.doneCondition).toBe("npm audit reports no advisories for browserify");
    expect(security?.tirionPrompt).toContain(
      "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.",
    );
  });

  it("security seed for transitive with fixAvailable true suggests overrides", () => {
    const vitals = vitalsWithAuditDetails(["deep-package"], {
      'deep-package': { isDirect: false, via: ["a", "b", "c"], fixAvailable: true },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Add an npm overrides entry in package.json that pins deep-package to the lowest version that clears the advisories, then install");
    expect(security?.doneCondition).toBe("npm audit reports no advisories for deep-package");
  });

  it("groups transitive packages by direct parent", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a", "pkg-b"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false }, directParents: ["parent"], directParentsAreDev: false, severity: "high" },
      'pkg-b': { isDirect: false, via: ["parent"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false }, directParents: ["parent"], directParentsAreDev: false, severity: "high" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade karma to 6.4.4 in package.json, which clears pkg-a, pkg-b");
    expect(security[0].doneCondition).toBe("npm audit reports no advisories for pkg-a");
    expect(security[0].tirionPrompt).toContain(
      "Set karma to 6.4.4 in package.json exactly as npm audit suggests, install once, then check the done condition. " +
        "Do not look up other versions with npm view unless that install fails.",
    );
    expect(security[0].tirionPrompt).toContain(
      "npm audit expects the other listed packages to clear with this upgrade. Do not chase them one by one; the job is done when the done condition holds.",
    );
    expect(security[0].tirionPrompt).not.toContain("This job also clears advisories for");
  });

  it("six packages sharing one fix and parent: title ends with 'and N more'", () => {
    const packages = ["pkg-1", "pkg-2", "pkg-3", "pkg-4", "pkg-5", "pkg-6"];
    const details: Record<string, { isDirect: boolean; via: string[]; fixAvailable: { name: string; version: string; isSemVerMajor: boolean }; directParents: string[]; directParentsAreDev: boolean; severity: string }> = {};
    for (const pkg of packages) {
      details[pkg] = { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false }, directParents: ["parent"], directParentsAreDev: false, severity: "high" };
    }
    const vitals = vitalsWithAuditDetails(packages, details);
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade lodash to 4.17.21 in package.json, which clears pkg-1, pkg-2, pkg-3, pkg-4, pkg-5 and 1 more");
    expect(security[0].doneCondition).toBe("npm audit reports no advisories for pkg-1");
    expect(security[0].tirionPrompt).toContain(
      "Set lodash to 4.17.21 in package.json exactly as npm audit suggests, install once, then check the done condition. " +
        "Do not look up other versions with npm view unless that install fails.",
    );
    expect(security[0].tirionPrompt).toContain(
      "npm audit expects the other listed packages to clear with this upgrade. Do not chase them one by one; the job is done when the done condition holds.",
    );
    expect(security[0].tirionPrompt).not.toContain("This job also clears advisories for");
  });

  it("transitive packages with different fixAvailable values stay separate jobs", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a", "pkg-b"], {
      'pkg-a': { isDirect: false, via: ["parent-a"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false } },
      'pkg-b': { isDirect: false, via: ["parent-b"], fixAvailable: { name: "karma", version: "6.4.5", isSemVerMajor: false } },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(2);
    expect(security.map((j) => j.title)).toEqual([
      "Upgrade karma to 6.4.4 in package.json, which clears pkg-a",
      "Upgrade karma to 6.4.5 in package.json, which clears pkg-b",
    ]);
    expect(security.map((j) => j.doneCondition)).toEqual([
      "npm audit reports no advisories for pkg-a",
      "npm audit reports no advisories for pkg-b",
    ]);
  });

  it("keeps ids, titles and done conditions unchanged for the same vitals", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a", "pkg-b", "left-pad"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false }, directParents: ["parent"], directParentsAreDev: false, severity: "high" },
      'pkg-b': { isDirect: false, via: ["parent"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false }, directParents: ["parent"], directParentsAreDev: false, severity: "high" },
      'left-pad': { isDirect: false, via: [], fixAvailable: false, directParents: [], directParentsAreDev: false, severity: "high", patchedVersionExists: true },
    });
    const plan = planJobs(vitals);

    expect(plan.jobs.map((job) => job.id)).toEqual(["J01", "J02"]);
    expect(plan.jobs.map((job) => job.title)).toEqual([
      "Upgrade karma to 6.4.4 in package.json, which clears pkg-a, pkg-b",
      "Add an npm overrides entry in package.json that pins left-pad to the lowest patched version outside the advisory range, then install",
    ]);
    expect(plan.jobs.map((job) => job.doneCondition)).toEqual([
      "npm audit reports no advisories for pkg-a",
      "npm audit reports no critical or high advisory for left-pad",
    ]);
  });

  it("writes a tirionPrompt that names the worktree, the done condition and per-concern guidance", () => {
    const plan = planJobs(sickVitals(), ISSUES);

    const build = plan.jobs[1];
    expect(build.doneCondition).toBe("npm run build exits 0");
    expect(build.tirionPrompt).toContain(
      "Your current directory is a git worktree of the patient, already on branch lazarus/job-J02. " +
        "Work only here: do not cd to another checkout, do not switch branches, and do not commit; the Surgeon commits your changes.",
    );
    expect(build.tirionPrompt).not.toContain(REPO_PATH);
    expect(build.tirionPrompt).toContain("Job J02 (concern: build): Make npm run build exit 0");
    expect(build.tirionPrompt).toContain("Done when: npm run build exits 0");
    expect(build.tirionPrompt).toContain("Keep the change minimal and covered by the existing tests.");

    const audit = plan.jobs.find((job) => job.concern === "security");
    expect(audit?.tirionPrompt).toContain("Upgrade form-data to clear its npm audit advisories");
    expect(audit?.tirionPrompt).toContain("Done when: npm audit reports no advisories for form-data");
    expect(audit?.tirionPrompt).toContain(
      "Change package.json (and package-lock.json if it exists) to a version that clears it, install with " +
        "the command in LAZARUS_PATIENT_INSTALL_COMMAND when set (else npm install), then check with the done " +
        "condition's command. Do not touch source files unless the new version breaks a test.",
    );

    const tests = plan.jobs.find((job) => job.concern === "tests");
    expect(tests?.tirionPrompt).toContain(
      "Run the test command in LAZARUS_PATIENT_TEST_COMMAND when set (else npm test), fix the code or the test " +
        "that is wrong, and do not delete or skip tests.",
    );

    // every job gets the same housekeeping line
    for (const job of plan.jobs) {
      expect(job.tirionPrompt).toContain(
        "Do not create files in the repository root, do not commit node_modules, coverage or .nyc_output, " +
          "and stop as soon as the done condition holds.",
      );
    }

    const bug = plan.jobs.at(-1);
    expect(bug?.title).toBe("Fix issue #17: Request hangs on redirects");
    expect(bug?.doneCondition).toBe("npm test passes with a regression test for issue #17");
    expect(bug?.tirionPrompt).toContain(
      "The patient's issue #17 says: After 10 redirects the agent hangs forever.",
    );
  });

  it("includes the new test suite guidance line in every job prompt", () => {
    const plan = planJobs(sickVitals(), ISSUES);
    for (const job of plan.jobs) {
      expect(job.tirionPrompt).toContain(
        "Do not run the patient's whole test suite; the Verifier runs it after you. Run at most the one or two test files that cover what you changed.",
      );
    }
  });

  it("includes the time-budget line in every job prompt", () => {
    const plan = planJobs(sickVitals(), ISSUES);
    for (const job of plan.jobs) {
      expect(job.tirionPrompt).toContain(
        "Aim to finish in under 10 minutes. Prefer the change the job title names over research.",
      );
    }
  });

  it("caps installs and the final npm audit in the security and deps guidance", () => {
    const plan = planJobs(sickVitals(), ISSUES);
    const installLine = "Install at most twice. Run npm audit once at the end to confirm, not after every step.";

    const security = plan.jobs.filter((job) => job.concern === "security");
    const deps = plan.jobs.filter((job) => job.concern === "deps");
    expect(security.length).toBeGreaterThan(0);
    expect(deps.length).toBeGreaterThan(0);
    for (const job of [...security, ...deps]) {
      expect(job.tirionPrompt).toContain(installLine);
    }
  });

  it("falls back to the exit status when the test counts are unusable", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: { command: "npm test", exitCode: 1, passed: null, failed: null, parsed: false },
    };
    const plan = planJobs(vitals);

    expect(plan.jobs.map((job) => job.title)).toEqual(["Make npm test exit 0"]);
    expect(plan.jobs[0].doneCondition).toBe("npm test exits 0");
  });

  it("names the failing counts when they were parsed", () => {
    const plan = planJobs(sickVitals());

    const tests = plan.jobs.find((job) => job.concern === "tests");
    expect(tests?.title).toBe("Fix the 2 failing tests");
    expect(tests?.doneCondition).toBe("npm test exits 0 and reports 8 passing and 0 failing");
  });

  it("fills in defaults when triage could not record a detail", () => {
    // no build script found: the plan still names the canonical check
    const noBuild: PatientVitals = {
      ...HEALTHY,
      build: { command: null, exitCode: null, ok: false, note: "package.json has no runnable scripts" },
    };
    const build = planJobs(noBuild).jobs[0];
    expect(build.title).toBe("Make npm run build exit 0");
    expect(build.doneCondition).toBe("npm run build exits 0");

    // failing tests whose passed count was never parsed
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: { command: "npm test", exitCode: 1, passed: null, failed: 2, parsed: true },
    };
    const tests = planJobs(vitals).jobs[0];
    expect(tests.doneCondition).toBe("npm test exits 0 and reports 0 passing and 0 failing");
  });

  it("caps the plan at 60 jobs and records how many findings were dropped", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      audit: {
        counts: { info: 0, low: 10, moderate: 10, high: 10, critical: 0 },
        packages: Array.from({ length: 30 }, (_, i) => `pkg-${String(i).padStart(2, "0")}`),
      },
      outdated: {
        count: 40,
        names: Array.from({ length: 40 }, (_, i) => `dep-${String(i).padStart(2, "0")}`),
      },
    };
    const plan = planJobs(vitals);

    expect(PLAN_JOB_CAP).toBe(60);
    expect(plan.jobs).toHaveLength(PLAN_JOB_CAP);
    expect(plan.totalFindings).toBe(70);
    expect(plan.droppedCount).toBe(10);
    expect(plan.jobs.at(-1)?.id).toBe("J60");
    // the cap keeps the front of the fixed rule order: security before deps
    expect(plan.jobs[0].concern).toBe("security");
    expect(plan.jobs.at(-1)?.concern).toBe("deps");
  });

  it("is deterministic: the same vitals always give the same plan", () => {
    const first = planJobs(sickVitals(), ISSUES);
    const second = planJobs(sickVitals(), ISSUES);

    expect(second).toEqual(first);
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("plans nothing for a healthy patient, and nothing when Sonar data is missing", () => {
    expect(planJobs(HEALTHY)).toEqual({ jobs: [], totalFindings: 0, droppedCount: 0, noSafeFix: [] });

    const noSonar: PatientVitals = {
      ...HEALTHY,
      sonar: { status: "missing_config", missing: ["SONAR_TOKEN"] },
    };
    expect(planJobs(noSonar)).toEqual({ jobs: [], totalFindings: 0, droppedCount: 0, noSafeFix: [] });
  });

  it("skips zero-valued Sonar metrics and tolerates an issue with no title or summary", () => {
    const bare = planJobs(HEALTHY, [{ number: 9 }]);
    expect(bare.jobs).toHaveLength(1);
    expect(bare.jobs[0].title).toBe("Fix issue #9");
    expect(bare.jobs[0].tirionPrompt).not.toContain("says:");
  });
});

// -- downgrade fixAvailable -----------------------------------------------------

describe("downgrade fixAvailable handling", () => {
  it("groups transitive packages with a downgrade fix into one job with 'do not downgrade' title", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a", "pkg-b"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "nyc", version: "3.1.0", isSemVerMajor: false, isDowngrade: true }, directParents: ["parent"], directParentsAreDev: false, severity: "critical" },
      'pkg-b': { isDirect: false, via: ["parent"], fixAvailable: { name: "nyc", version: "3.1.0", isSemVerMajor: false, isDowngrade: true }, directParents: ["parent"], directParentsAreDev: false, severity: "critical" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Clear the advisories reached through parent without downgrading it: add an npm overrides entry that moves pkg-a, pkg-b to a maintained version outside the advisory range, or replace parent if only a script the night's tests do not run uses it");
    expect(security[0].doneCondition).toBe("npm audit reports no critical or high advisory for pkg-a, pkg-b");
    expect(security[0].tirionPrompt).toContain("This job covers: pkg-a, pkg-b");
    expect(security[0].tirionPrompt).toContain(
      "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.",
    );
  });

  it("solo transitive package with downgrade fix gets the 'do not downgrade' title", () => {
    const vitals = vitalsWithAuditDetails(["elliptic"], {
      elliptic: { isDirect: false, via: ["browserify"], fixAvailable: { name: "browserify", version: "16.0.0", isSemVerMajor: true, isDowngrade: true } },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Upgrade browserify in package.json to the newest version that clears elliptic (npm audit suggests 16.0.0, an older major, so do not downgrade)");
    expect(security?.title).not.toContain("to 16.0.0 in package.json");
    expect(security?.tirionPrompt).toContain(
      "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.",
    );
  });

  it("normal fixAvailable (not a downgrade) keeps today's title", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false, isDowngrade: false } },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Upgrade karma to 6.4.4 in package.json, which clears pkg-a");
    expect(security?.title).not.toContain("do not downgrade");
  });

  it("mixed group: non-downgrade fix takes precedence for critical/high", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a", "pkg-b"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false, isDowngrade: true }, directParents: ["parent"], directParentsAreDev: false, severity: "critical" },
      'pkg-b': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false, isDowngrade: false }, directParents: ["parent"], directParentsAreDev: false, severity: "critical" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade lodash to 4.17.21 in package.json, which clears pkg-a, pkg-b");
  });

  it("fixAvailable true/false or missing isDowngrade is treated as normal (not downgrade)", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false } }, // no isDowngrade
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Upgrade lodash to 4.17.21 in package.json, which clears pkg-a");
  });
});

// -- LAZARUS_PLAN_CONCERNS ------------------------------------------------------

describe("LAZARUS_PLAN_CONCERNS", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("keeps only the named concerns, in the normal order, with ids from J01", () => {
    vi.stubEnv("LAZARUS_PLAN_CONCERNS", "security,deps");
    const plan = planJobs(sickVitals(), ISSUES);

    expect(plan.jobs.map((job) => job.concern)).toEqual(["security", "security", "deps", "deps"]);
    expect(plan.jobs.map((job) => job.id)).toEqual(["J01", "J02", "J03", "J04"]);
    expect(plan.totalFindings).toBe(4);
    expect(plan.droppedCount).toBe(0);
  });

  it("applies the filter before the job cap", () => {
    vi.stubEnv("LAZARUS_PLAN_CONCERNS", "deps");
    const vitals: PatientVitals = {
      ...HEALTHY,
      audit: {
        counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 30 },
        packages: Array.from({ length: 30 }, (_, i) => `pkg-${i}`),
      },
      outdated: { count: 40, names: Array.from({ length: 40 }, (_, i) => `dep-${i}`) },
    };
    const plan = planJobs(vitals);

    expect(plan.jobs).toHaveLength(40);
    expect(plan.totalFindings).toBe(40);
    expect(plan.droppedCount).toBe(0);
    expect(plan.jobs[0].id).toBe("J01");
  });

  it("ignores unknown names and keeps the full plan when nothing known remains", () => {
    vi.stubEnv("LAZARUS_PLAN_CONCERNS", "security,wibble");
    const half = planJobs(sickVitals(), ISSUES);
    expect(half.jobs.map((job) => job.concern)).toEqual(["security", "security"]);

    vi.stubEnv("LAZARUS_PLAN_CONCERNS", "wibble,");
    const full = planJobs(sickVitals(), ISSUES);
    expect(full).toEqual(planJobs(sickVitals(), ISSUES));
    expect(full.jobs).toHaveLength(12);
  });

  it("leaves the plan unchanged when unset", () => {
    delete process.env.LAZARUS_PLAN_CONCERNS;
    const plan = planJobs(sickVitals(), ISSUES);

    expect(plan.jobs).toHaveLength(12);
    expect(plan.jobs.map((job) => job.concern)).toEqual([
      "build", "build", "tests", "security", "security", "deps", "deps", "smells", "smells", "smells", "smells", "bugs",
    ]);
  });
});

// -- planJobsWithModel ----------------------------------------------------------

describe("planJobsWithModel", () => {
  it("is not wired in: without an injected planner it falls back to the rules", async () => {
    const vitals = sickVitals();
    expect(await planJobsWithModel(vitals, ISSUES)).toEqual(planJobs(vitals, ISSUES));
  });

  it("accepts a model planner for the later Omega agent step", async () => {
    const modelPlan: Plan = { jobs: [], totalFindings: 0, droppedCount: 0 };
    const modelPlanner = () => modelPlan;
    expect(await planJobsWithModel(sickVitals(), [], modelPlanner)).toBe(modelPlan);
  });
});

// -- buildPlan ----------------------------------------------------------------

describe("buildPlan", () => {
  it("plans, logs plan.ready and checkpoints the step", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const plan = await buildPlan({ vitals: sickVitals(), logger, checkpoints });

    expect(plan.jobs).toHaveLength(11);
    const records = await checkpoints.load();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ jobId: "planner", step: PLANNER_STEP, status: "done" });
    expect(records[0].detail).toEqual(plan);

    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual(["plan.step.started", "plan.step.finished", "plan.ready"]);
    const ready = events.at(-1);
    expect(ready?.agent).toBe("planner");
    expect(ready?.job).toBe("planner");
    expect(ready?.detail?.jobCount).toBe(11);
    expect(ready?.detail?.droppedCount).toBe(0);
    expect(ready?.detail?.firstTitles).toEqual(plan.jobs.slice(0, 5).map((job) => job.title));
  });

  it("does not plan twice on a resumed night: the recorded plan comes back as-is", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const first = await buildPlan({ vitals: sickVitals(), logger, checkpoints });

    // A fresh store over the same state file, like a restarted night, and
    // vitals that would plan differently: the recorded plan must win.
    const second = await buildPlan({
      vitals: HEALTHY,
      logger,
      checkpoints: await openCheckpoints(),
    });

    expect(second).toEqual(first);
    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual([
      "plan.step.started",
      "plan.step.finished",
      "plan.ready",
      "plan.step.skipped",
    ]);
  });

  it("marks the step failed when planning throws, and plans again on the next run", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    await expect(
      buildPlan({ vitals: {} as unknown as PatientVitals, logger, checkpoints }),
    ).rejects.toThrow();

    const failed = (await checkpoints.load()).at(-1);
    expect(failed).toMatchObject({ jobId: "planner", step: PLANNER_STEP, status: "failed" });

    const plan = await buildPlan({ vitals: sickVitals(), logger, checkpoints });
    expect(plan.jobs).toHaveLength(11);

    const events = await readEvents(logger);
    expect(events.map((event) => event.event)).toEqual([
      "plan.step.started",
      "plan.step.failed",
      "plan.step.started",
      "plan.step.finished",
      "plan.ready",
    ]);
  });

  it("records a non-Error throw as the failure message", async () => {
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const vitals = {};
    Object.defineProperty(vitals, "install", {
      get() {
        throw "install exploded";
      },
    });

    const thrown = await buildPlan({ vitals: vitals as unknown as PatientVitals, logger, checkpoints }).catch(
      (err: unknown) => err,
    );
    expect(thrown).toBe("install exploded");

    const failed = (await checkpoints.load()).at(-1);
    expect(failed).toMatchObject({ status: "failed", detail: { error: "install exploded" } });
  });

  it("works without a logger or checkpoints", async () => {
    const plan = await buildPlan({ vitals: HEALTHY });
    expect(plan).toEqual({ jobs: [], totalFindings: 0, droppedCount: 0, noSafeFix: [] });
  });
});
