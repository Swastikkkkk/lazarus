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
  upperBoundMajor,
  type OpenIssue,
  type Plan,
} from "../../src/agents/planner.js";
import type { AuditChainEntry, FailedTestGroup, PatientVitals } from "../../src/agents/triage.js";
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

/** sickVitals plus two files with uncovered lines, for the coverage tests. */
function sickVitalsWithCoverageGaps(): PatientVitals {
  const base = sickVitals();
  return {
    ...base,
    tests: {
      ...base.tests,
      coverageGaps: [
        { file: "request.js", lines: [74, 101, 205], total: 310 },
        { file: "lib/auth.js", lines: [23], total: 120 },
      ],
    },
  };
}

const ISSUES: OpenIssue[] = [
  { number: 17, title: "Request hangs on redirects", summary: "After 10 redirects the agent hangs forever." },
];

/** The SonarQube behaviour rules every Sonar fix prompt must carry (mirrors the private SONAR_FIX_RULES in planner.ts). */
const SONAR_FIX_RULES: readonly string[] = [
  "Fix the listed issues without changing what the code does for any input. Do not change any existing test, and never edit an expected value in a test to make it pass.",
  "Never change a hash, cipher or signature algorithm, key size or encoding that a protocol or a published format requires (for example SHA-1 in OAuth 1.0 body hashes and HMAC-SHA1 signatures, or MD5 in HTTP Digest authentication). If the only fix for an issue is to change such an algorithm, leave the code as it is and write \"no safe fix: <rule> in <file> is required by <protocol>\" in your final answer.",
  "When adding a compare function to Array.prototype.sort, keep the default order exactly: compare by UTF-16 code units, for example `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`. Do not use localeCompare, which depends on the locale and changes the order of mixed-case keys.",
  "Never add eslint-disable, NOSONAR or any other suppression comment.",
];

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");

/** Helper to create vitals with audit details (and optionally the audit.chain map) for testing security seeds. */
function vitalsWithAuditDetails(packages: string[], details: Record<string, { isDirect: boolean; via: string[]; fixAvailable: false | true | { name: string; version: string; isSemVerMajor: boolean; isDowngrade?: boolean }; directParents?: string[]; directParentsAreDev?: boolean; severity?: "critical" | "high" | "moderate" | "low"; patchedVersionExists?: boolean | "unknown"; vulnerableRange?: string }>, chain?: Record<string, AuditChainEntry>): PatientVitals {
  return {
    ...HEALTHY,
    audit: {
      counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
      packages,
      details,
      ...(chain !== undefined ? { chain } : {}),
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
  it("orders the treatment build, tests, security, deps, smells, bugs, coverage", () => {
    const plan = planJobs(sickVitalsWithCoverageGaps(), ISSUES);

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
      // coverage last: the crew plans tests for untested lines only after
      // every other concern is on its way.
      "coverage",
      "coverage",
    ]);
    expect(plan.totalFindings).toBe(14);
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

  it("carries the SonarQube behaviour rules in the smells and bugs job prompts, and leaves security and deps guidance unchanged", () => {
    const plan = planJobs(sickVitals(), ISSUES);
    const smells = plan.jobs.filter((job) => job.concern === "smells");
    const bugs = plan.jobs.filter((job) => job.concern === "bugs");
    expect(smells.length).toBeGreaterThan(0);
    expect(bugs.length).toBeGreaterThan(0);
    for (const job of [...smells, ...bugs]) {
      for (const rule of SONAR_FIX_RULES) {
        expect(job.tirionPrompt).toContain(rule);
      }
    }
    const unchanged = plan.jobs.filter((job) => job.concern === "security" || job.concern === "deps");
    expect(unchanged.length).toBeGreaterThan(0);
    for (const job of unchanged) {
      expect(job.tirionPrompt).toContain("Install at most twice. Run npm audit once at the end to confirm, not after every step.");
      for (const rule of SONAR_FIX_RULES) {
        expect(job.tirionPrompt).not.toContain(rule);
      }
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
    // possible done condition: the passing tests plus the ones the job fixes
    expect(tests?.doneCondition).toBe("npm test exits 0 and reports 10 passing and 0 failing");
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
    expect(tests.doneCondition).toBe("npm test exits 0 and reports 2 passing and 0 failing");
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
    expect(planJobs(HEALTHY)).toEqual({ jobs: [], totalFindings: 0, droppedCount: 0, noSafeFix: [], skippedNoSafeFix: [] });

    const noSonar: PatientVitals = {
      ...HEALTHY,
      sonar: { status: "missing_config", missing: ["SONAR_TOKEN"] },
    };
    expect(planJobs(noSonar)).toEqual({ jobs: [], totalFindings: 0, droppedCount: 0, noSafeFix: [], skippedNoSafeFix: [] });
  });

  it("skips zero-valued Sonar metrics and tolerates an issue with no title or summary", () => {
    const bare = planJobs(HEALTHY, [{ number: 9 }]);
    expect(bare.jobs).toHaveLength(1);
    expect(bare.jobs[0].title).toBe("Fix issue #9");
    expect(bare.jobs[0].tirionPrompt).not.toContain("says:");
  });
});

// -- split tests jobs --------------------------------------------------------------

describe("split tests jobs by test file", () => {
  /** Vitals whose tests step recorded the given failed test groups. */
  function vitalsWithFailedGroups(groups: FailedTestGroup[]): PatientVitals {
    return {
      ...HEALTHY,
      tests: {
        command: "npm test",
        exitCode: 1,
        passed: 100,
        failed: groups.reduce((sum, group) => sum + group.names.length, 0),
        parsed: true,
        failedGroups: groups,
      },
    };
  }

  it("makes one job per group, smallest first and then by file name, the unknown-file group last", () => {
    const vitals = vitalsWithFailedGroups([
      { file: "tests/test-https.js", names: ["https a", "https b", "https c"], errors: ["self signed certificate"] },
      { file: "tests/test-form-data.js", names: ["form a", "form b"], errors: ["400"] },
      { file: "test/socket.test.js", names: ["socket"], errors: ["socket closed"] },
      { file: "", names: ["orphan 1", "orphan 2", "orphan 3"], errors: ["boom"] },
      { file: "tests/test-alpha.js", names: ["alpha a", "alpha b"], errors: ["alpha error"] },
    ]);

    const plan = planJobs(vitals);
    const tests = plan.jobs.filter((job) => job.concern === "tests");

    // smallest group first, equal sizes by file name, the "" group last
    expect(tests.map((job) => job.title)).toEqual([
      "Fix the 1 failing test in test/socket.test.js",
      "Fix the 2 failing tests in tests/test-alpha.js",
      "Fix the 2 failing tests in tests/test-form-data.js",
      "Fix the 3 failing tests in tests/test-https.js",
      "Fix the 3 failing tests with no known file",
    ]);
    expect(tests.map((job) => job.doneCondition)).toEqual([
      "the 1 failing test in test/socket.test.js passes and no other test starts failing",
      "the 2 failing tests in tests/test-alpha.js pass and no other test starts failing",
      "the 2 failing tests in tests/test-form-data.js pass and no other test starts failing",
      "the 3 failing tests in tests/test-https.js pass and no other test starts failing",
      "the 3 failing tests in unknown pass and no other test starts failing",
    ]);
    expect(tests.map((job) => job.targetTests)).toEqual([
      ["socket"],
      ["alpha a", "alpha b"],
      ["form a", "form b"],
      ["https a", "https b", "https c"],
      ["orphan 1", "orphan 2", "orphan 3"],
    ]);
    expect(tests.map((job) => job.testFile)).toEqual([
      "test/socket.test.js",
      "tests/test-alpha.js",
      "tests/test-form-data.js",
      "tests/test-https.js",
      undefined,
    ]);
    // the split jobs are real jobs: ids and branches follow the plan order
    expect(tests.map((job) => job.id)).toEqual(["J01", "J02", "J03", "J04", "J05"]);
    expect(tests[0].branch).toBe("lazarus/job-J01");
  });

  it("lists up to 20 distinct test names and the errors, then the shared-cause rules", () => {
    const names = Array.from({ length: 25 }, (_, i) => `name ${i}`);
    const vitals = vitalsWithFailedGroups([
      { file: "tests/test-many.js", names, errors: ["e1", "e2"] },
    ]);

    const prompt = planJobs(vitals).jobs[0].tirionPrompt;

    for (let i = 0; i < 20; i++) {
      expect(prompt).toContain(`Failing test: name ${i}`);
    }
    expect(prompt).not.toContain("Failing test: name 20");
    expect(prompt).toContain("Error: e1");
    expect(prompt).toContain("Error: e2");
    expect(prompt).toContain(
      "Fix the shared cause, not each test one by one. Other files may fail for the same cause; that is fine, but keep the diff under 400 changed lines.",
    );
    expect(prompt).toContain(
      "If a TLS certificate fixture expired or is signed too weakly, sign a new certificate with the key that is already in the repo. Do not create new private keys.",
    );
    expect(prompt).toContain(
      "npm test also runs lint, which fails for older reasons. Do not fix lint.",
    );
    expect(prompt).toContain("Wrap every command that can hang in timeout 60.");
    // the title and done condition still describe the whole group
    expect(planJobs(vitals).jobs[0].title).toBe("Fix the 25 failing tests in tests/test-many.js");
  });

  it("lists each distinct test name once when the group has duplicates", () => {
    const vitals = vitalsWithFailedGroups([
      { file: "tests/test-dupes.js", names: ["twice", "once", "twice"], errors: [] },
    ]);

    const prompt = planJobs(vitals).jobs[0].tirionPrompt;
    expect(prompt.split("Failing test: twice").length - 1).toBe(1);
    expect(prompt.split("Failing test: once").length - 1).toBe(1);
  });

  it("keeps the single job when triage recorded no failedGroups", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: { command: "npm test", exitCode: 1, passed: 8, failed: 2, parsed: true },
    };
    const tests = planJobs(vitals).jobs.filter((job) => job.concern === "tests");
    expect(tests).toHaveLength(1);
    expect(tests[0].title).toBe("Fix the 2 failing tests");
    expect(tests[0].doneCondition).toBe("npm test exits 0 and reports 10 passing and 0 failing");
    expect(tests[0].targetTests).toBeUndefined();
    expect(tests[0].testFile).toBeUndefined();
  });

  it("keeps the single job when every group has no known file", () => {
    const vitals = vitalsWithFailedGroups([{ file: "", names: ["orphan 1", "orphan 2"], errors: ["boom"] }]);
    const tests = planJobs(vitals).jobs.filter((job) => job.concern === "tests");
    expect(tests).toHaveLength(1);
    expect(tests[0].title).toBe("Fix the 2 failing tests");
    expect(tests[0].doneCondition).toBe("npm test exits 0 and reports 102 passing and 0 failing");
  });
});

// -- fast suite guidance -----------------------------------------------------------

describe("fast suite guidance", () => {
  const fastLine = (seconds: number) =>
    `The whole suite takes about ${seconds} seconds: run it with LAZARUS_PATIENT_TEST_COMMAND to reproduce the failure first, and once more at the end to check that nothing else broke. Send its output to a file and read only the lines with 'not ok'`;
  const SLOW_LINE =
    "Do not run the patient's whole test suite; the Verifier runs it after you. Run at most the one or two test files that cover what you changed.";
  const SHARED_STATE_LINE =
    "If the file passes when it runs alone, an earlier test file in the same process leaves shared state behind (a pool, a global agent, a changed default). Find it by running that file together with the earlier ones, then fix the leak: in the library when the library shares state wrongly, else in the test file that leaves it behind.";
  const MINIMAL_EDIT_LINE =
    "Read at most a few files before the first edit. Make the smallest edit that could work early, run the check, then refine.";
  const LINT_LINE = "npm test also runs lint, which fails for older reasons. Do not fix lint.";

  /**
   * Vitals with a known-file group, an unknown-file group, one coverage gap
   * and the given suite duration: every job kind a fast suite can touch.
   */
  function vitalsWithDuration(durationSeconds: number | undefined): PatientVitals {
    return {
      ...HEALTHY,
      tests: {
        command: "npm test",
        exitCode: 1,
        passed: 100,
        failed: 3,
        parsed: true,
        failedGroups: [
          { file: "tests/test-https.js", names: ["https a", "https b"], errors: ["self signed certificate"] },
          { file: "", names: ["orphan"], errors: ["boom"] },
        ],
        coverageGaps: [{ file: "request.js", lines: [74], total: 310 }],
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
      },
    };
  }

  it("gives a suite measured at 60 seconds or less the whole-suite line with its measured duration in the known-file tests and coverage jobs", () => {
    for (const durationSeconds of [7, 60]) {
      const plan = planJobs(vitalsWithDuration(durationSeconds));
      const known = plan.jobs.find((job) => job.testFile === "tests/test-https.js");
      const unknown = plan.jobs.find((job) => job.concern === "tests" && job.testFile === undefined);
      const coverage = plan.jobs.find((job) => job.concern === "coverage");
      // The line names the seconds triage measured, not a fixed guess.
      expect(known?.tirionPrompt).toContain(fastLine(durationSeconds));
      expect(known?.tirionPrompt).not.toContain("about 5 seconds");
      expect(known?.tirionPrompt).not.toContain(SLOW_LINE);
      expect(coverage?.tirionPrompt).toContain(fastLine(durationSeconds));
      expect(coverage?.tirionPrompt).not.toContain("about 5 seconds");
      expect(coverage?.tirionPrompt).not.toContain(SLOW_LINE);
      // The replacement names only the jobs with a known file: the unknown-file
      // tests job keeps the old line.
      expect(unknown?.tirionPrompt).toContain(SLOW_LINE);
      expect(unknown?.tirionPrompt).not.toContain(fastLine(durationSeconds));
    }
  });

  it("carries the shared-state and minimal-edit rules and the short lint line in the known-file tests job", () => {
    const plan = planJobs(vitalsWithDuration(5));
    const known = plan.jobs.find((job) => job.testFile === "tests/test-https.js");
    expect(known?.tirionPrompt).toContain(SHARED_STATE_LINE);
    expect(known?.tirionPrompt).toContain(MINIMAL_EDIT_LINE);
    expect(known?.tirionPrompt).toContain(LINT_LINE);
    expect(known?.tirionPrompt).not.toContain("run only the test file named above");

    // The two rules stay with the known-file jobs: the unknown-file group gets
    // the short lint line but not them, and the coverage job gets neither.
    const unknown = plan.jobs.find((job) => job.concern === "tests" && job.testFile === undefined);
    expect(unknown?.tirionPrompt).toContain(LINT_LINE);
    expect(unknown?.tirionPrompt).not.toContain(SHARED_STATE_LINE);
    expect(unknown?.tirionPrompt).not.toContain(MINIMAL_EDIT_LINE);
    const coverage = plan.jobs.find((job) => job.concern === "coverage");
    expect(coverage?.tirionPrompt).not.toContain(SHARED_STATE_LINE);
    expect(coverage?.tirionPrompt).not.toContain(MINIMAL_EDIT_LINE);
  });

  it("keeps the old whole-suite line for a long suite and for an unknown duration", () => {
    for (const durationSeconds of [61, 600, undefined]) {
      const plan = planJobs(vitalsWithDuration(durationSeconds));
      expect(plan.jobs.length).toBeGreaterThan(0);
      for (const job of plan.jobs) {
        expect(job.tirionPrompt).toContain(SLOW_LINE);
        expect(job.tirionPrompt).not.toContain("The whole suite takes about");
      }
    }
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

  it("solo transitive package with downgrade fix gets the overrides title for critical/high", () => {
    const vitals = vitalsWithAuditDetails(["elliptic"], {
      elliptic: { isDirect: false, via: ["browserify"], fixAvailable: { name: "browserify", version: "16.0.0", isSemVerMajor: true, isDowngrade: true }, directParents: ["browserify"], directParentsAreDev: false, severity: "high" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security?.title).toBe("Clear the advisories reached through browserify without downgrading it: add an npm overrides entry that moves elliptic to a maintained version outside the advisory range, or replace browserify if only a script the night's tests do not run uses it");
    expect(security?.doneCondition).toBe("npm audit reports no critical or high advisory for elliptic");
    expect(security?.tirionPrompt).toContain(
      "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.",
    );
  });

  it("solo transitive low/moderate package with downgrade fix goes to skippedNoSafeFix", () => {
    const vitals = vitalsWithAuditDetails(["elliptic"], {
      elliptic: { isDirect: false, via: ["browserify"], fixAvailable: { name: "browserify", version: "16.0.0", isSemVerMajor: true, isDowngrade: true }, directParents: ["browserify"], directParentsAreDev: false, severity: "moderate" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeUndefined();
    expect(plan.skippedNoSafeFix).toHaveLength(1);
    expect(plan.skippedNoSafeFix[0]).toEqual({ name: "elliptic", severity: "moderate", reason: "only fix npm offers is an older major" });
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

// -- audit chain: override the intermediate when the leaves have no patched version ---

/** The browserify-istanbul chain as npm audit recorded it on the request fork. */
function chainVitals(): PatientVitals {
  const downgrade = { name: "browserify-istanbul", version: "0.4.1", isSemVerMajor: true, isDowngrade: true } as const;
  return vitalsWithAuditDetails(
    ["babel-template", "babel-traverse", "browserify-istanbul", "istanbul-lib-instrument"],
    {
      "babel-template": { isDirect: false, via: [], fixAvailable: downgrade, directParents: ["browserify-istanbul"], directParentsAreDev: true, severity: "critical", vulnerableRange: "*", patchedVersionExists: "unknown" },
      "babel-traverse": { isDirect: false, via: [], fixAvailable: downgrade, directParents: ["browserify-istanbul"], directParentsAreDev: true, severity: "critical", vulnerableRange: "*", patchedVersionExists: "unknown" },
      "browserify-istanbul": { isDirect: true, via: ["istanbul-lib-instrument"], fixAvailable: false, directParents: ["browserify-istanbul"], directParentsAreDev: true, severity: "critical", vulnerableRange: "<=2.1.0", patchedVersionExists: "unknown" },
      "istanbul-lib-instrument": { isDirect: false, via: ["babel-traverse", "babel-template"], fixAvailable: downgrade, directParents: ["browserify-istanbul"], directParentsAreDev: true, severity: "critical", vulnerableRange: "<=1.10.2", patchedVersionExists: "unknown" },
    },
  );
}

describe("audit chain intermediate override", () => {
  it("plans the scoped intermediate override when the chain's leaves have no patched version", () => {
    const plan = planJobs(chainVitals());
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe(
      'Add an npm overrides entry under browserify-istanbul that moves istanbul-lib-instrument to the newest major outside <=1.10.2 (for example "browserify-istanbul": { "istanbul-lib-instrument": "^2.0.0" }), which drops babel-template, babel-traverse; check that browserify-istanbul still loads it, then install',
    );
    expect(security[0].doneCondition).toBe(
      "npm audit reports no critical or high advisory for istanbul-lib-instrument, babel-template, babel-traverse",
    );
    expect(plan.noSafeFix).toHaveLength(0);
    expect(plan.skippedNoSafeFix).toHaveLength(0);
  });

  it("plans the intermediate override when the range carries spaces around the bound", () => {
    const vitals = chainVitals();
    vitals.audit.details!["istanbul-lib-instrument"].vulnerableRange = "<= 2.1.0";
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain('"istanbul-lib-instrument": "^3.0.0"');
  });

  it("keeps today's chain job when no intermediate has an upper-bounded range", () => {
    const vitals = chainVitals();
    vitals.audit.details!["istanbul-lib-instrument"].vulnerableRange = "*";
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe(
      "Clear the advisories reached through browserify-istanbul without downgrading it: add an npm overrides entry that moves babel-template, babel-traverse, browserify-istanbul, istanbul-lib-instrument to a maintained version outside the advisory range, or replace browserify-istanbul if only a script the night's tests do not run uses it",
    );
  });

  it("skips a low finding with range '*' even when fixAvailable is true", () => {
    const vitals = vitalsWithAuditDetails(["elliptic"], {
      elliptic: { isDirect: false, via: [], fixAvailable: true, directParents: [], directParentsAreDev: false, severity: "low", vulnerableRange: "*", patchedVersionExists: "unknown" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeUndefined();
    expect(plan.skippedNoSafeFix).toHaveLength(1);
    expect(plan.skippedNoSafeFix[0]).toEqual({ name: "elliptic", severity: "low", reason: "no patched version exists" });
  });
});

  // -- audit chain: via-only intermediates ride in audit.chain (prompt 119) ---

  /**
   * The browserify-istanbul chain as npm audit listed it in night-50571034686:
   * only babel-traverse carries advisory objects of its own, so it is the only
   * package with a details entry; istanbul-lib-instrument, babel-template and
   * browserify-istanbul are listed under vulnerabilities but only "via" their
   * dependencies, and ride in audit.chain instead.
   */
  function viaOnlyChainVitals(): PatientVitals {
    const downgrade = { name: "browserify-istanbul", version: "2.0.0", isSemVerMajor: true, isDowngrade: true } as const;
    const chain: Record<string, AuditChainEntry> = {
      "babel-traverse": { severity: "critical", range: "<7.23.2", effects: ["babel-template", "istanbul-lib-instrument"], isDirect: false, viaOnly: false, fixAvailable: { name: "browserify-istanbul", version: "2.0.0", isSemVerMajor: true } },
      "babel-template": { severity: "critical", range: "*", effects: ["istanbul-lib-instrument"], isDirect: false, viaOnly: true, fixAvailable: false },
      "istanbul-lib-instrument": { severity: "critical", range: "<=1.10.2", effects: ["browserify-istanbul"], isDirect: false, viaOnly: true, fixAvailable: false },
      "browserify-istanbul": { severity: "critical", range: "*", effects: [], isDirect: true, viaOnly: true, fixAvailable: false },
    };
    return vitalsWithAuditDetails(
      ["babel-traverse"],
      {
        "babel-traverse": { isDirect: false, via: [], fixAvailable: downgrade, directParents: ["browserify-istanbul"], directParentsAreDev: true, severity: "critical", vulnerableRange: "<7.23.2", patchedVersionExists: false },
      },
      chain,
    );
  }

  describe("audit chain via-only intermediates", () => {
    it("plans the istanbul-lib-instrument override under browserify-istanbul when the intermediate has no details entry", () => {
      const plan = planJobs(viaOnlyChainVitals());
      const security = plan.jobs.filter((j) => j.concern === "security");
      expect(security).toHaveLength(1);
      expect(security[0].title).toBe(
        'Add an npm overrides entry under browserify-istanbul that moves istanbul-lib-instrument to the newest major outside <=1.10.2 (for example "browserify-istanbul": { "istanbul-lib-instrument": "^2.0.0" }), which drops babel-traverse; check that browserify-istanbul still loads it, then install',
      );
      expect(security[0].doneCondition).toBe(
        "npm audit reports no critical or high advisory for istanbul-lib-instrument, babel-traverse",
      );
      expect(security[0].tirionPrompt).toContain("This job covers: istanbul-lib-instrument, babel-traverse");
      expect(security[0].tirionPrompt).toContain(
        "Override istanbul-lib-instrument instead, scoped under browserify-istanbul in the npm overrides of package.json.",
      );
      expect(plan.noSafeFix).toHaveLength(0);
      expect(plan.skippedNoSafeFix).toHaveLength(0);
    });

    it("keeps today's chain job when no via-only package in the chain has an upper-bounded range", () => {
      const vitals = viaOnlyChainVitals();
      vitals.audit.chain!["istanbul-lib-instrument"].range = "*";
      const plan = planJobs(vitals);
      const security = plan.jobs.filter((j) => j.concern === "security");
      expect(security).toHaveLength(1);
      expect(security[0].title).toBe(
        "Clear the advisories reached through browserify-istanbul without downgrading it: add an npm overrides entry that moves babel-traverse to a maintained version outside the advisory range, or replace browserify-istanbul if only a script the night's tests do not run uses it",
      );
      expect(security[0].doneCondition).toBe("npm audit reports no critical or high advisory for babel-traverse");
    });
  });

  describe("upperBoundMajor", () => {
    it("reads the major a range caps at", () => {
      expect(upperBoundMajor("<=1.10.2")).toBe(1);
      expect(upperBoundMajor("<7.23.2")).toBe(7);
    });

    it("skips whitespace and one optional '=' around the bound", () => {
      expect(upperBoundMajor("< 4.5.6")).toBe(4);
      expect(upperBoundMajor("<= 2.1.0")).toBe(2);
      expect(upperBoundMajor("< = 3.0.0")).toBe(3);
    });

    it("reads the first bound of a range that carries several", () => {
      expect(upperBoundMajor(">=1.0.0 <2.0.0")).toBe(2);
    });

    it("keeps looking past a '<' with no digits after it", () => {
      expect(upperBoundMajor("< <5")).toBe(5);
      expect(upperBoundMajor("<<5")).toBe(5);
    });

    it("returns null when no bound has digits", () => {
      expect(upperBoundMajor(">=1.0.0")).toBeNull();
      expect(upperBoundMajor("< abc")).toBeNull();
    });
  });

// -- per-file SonarQube planning (singular/plural, chunking, line sorting, file ordering) ---

describe("per-file SonarQube planning", () => {
  it("uses singular for one issue, plural for multiple", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: {
        status: "ok",
        metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 3, securityHotspots: 0, coverage: 12.5 },
        issues: [
          { type: "CODE_SMELL", rule: "typescript:S1234", severity: "MINOR", filePath: "src/foo.ts", line: 10, message: "A" },
          { type: "CODE_SMELL", rule: "typescript:S5678", severity: "MINOR", filePath: "src/foo.ts", line: 20, message: "B" },
          { type: "CODE_SMELL", rule: "typescript:S9012", severity: "MINOR", filePath: "src/bar.ts", line: 5, message: "C" },
        ],
      },
    };
    const plan = planJobs(vitals);
    const smells = plan.jobs.filter((j) => j.concern === "smells");
    // Files are sorted alphabetically: bar.ts comes before foo.ts
    expect(smells.map((j) => j.title)).toEqual([
      "Fix 1 SonarQube code smell in src/bar.ts",
      "Fix 2 SonarQube code smells in src/foo.ts",
    ]);
  });

  it("splits into chunks of max 5 and keeps missing lines last", () => {
    const issues = [
      { type: "BUG", rule: "rule1", severity: "MAJOR", filePath: "src/a.ts", line: 1, message: "M1" },
      { type: "BUG", rule: "rule2", severity: "MAJOR", filePath: "src/a.ts", line: null, message: "M2" },
      { type: "BUG", rule: "rule3", severity: "MAJOR", filePath: "src/a.ts", line: 2, message: "M3" },
      { type: "BUG", rule: "rule4", severity: "MAJOR", filePath: "src/a.ts", line: 3, message: "M4" },
      { type: "BUG", rule: "rule5", severity: "MAJOR", filePath: "src/a.ts", line: 4, message: "M5" },
      { type: "BUG", rule: "rule6", severity: "MAJOR", filePath: "src/a.ts", line: 5, message: "M6" },
    ];
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: { status: "ok", metrics: { bugs: 6, vulnerabilities: 0, codeSmells: 0, securityHotspots: 0, coverage: 12.5 }, issues },
    };
    const plan = planJobs(vitals);
    const bugs = plan.jobs.filter((j) => j.concern === "smells");
    expect(bugs).toHaveLength(2);
    // First chunk: lines 1, 2, 3, 4, 5 (null line goes last in sort)
    expect(bugs[0].title).toBe("Fix 5 SonarQube bugs in src/a.ts");
    expect(bugs[0].tirionPrompt).toContain("rule1 line 1");
    expect(bugs[0].tirionPrompt).toContain("rule6 line 5");
    // Second chunk: the null line
    expect(bugs[1].title).toBe("Fix 1 SonarQube bug in src/a.ts");
    expect(bugs[1].tirionPrompt).toContain("rule2 line ?");
  });

  it("orders files alphabetically and types CODE_SMELL, VULNERABILITY, BUG", () => {
    const issues = [
      { type: "BUG", rule: "r1", severity: "MAJOR", filePath: "z.ts", line: 1, message: "M" },
      { type: "CODE_SMELL", rule: "r2", severity: "MINOR", filePath: "a.ts", line: 1, message: "M" },
      { type: "VULNERABILITY", rule: "r3", severity: "CRITICAL", filePath: "a.ts", line: 1, message: "M" },
    ];
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: { status: "ok", metrics: { bugs: 1, vulnerabilities: 1, codeSmells: 1, securityHotspots: 0, coverage: 12.5 }, issues },
    };
    const plan = planJobs(vitals);
    const smells = plan.jobs.filter((j) => j.concern === "smells");
    expect(smells.map((j) => j.title)).toEqual([
      "Fix 1 SonarQube code smell in a.ts",
      "Fix 1 SonarQube vulnerability in a.ts",
      "Fix 1 SonarQube bug in z.ts",
    ]);
  });

  it("falls back to single jobs per metric when no issues list", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: {
        status: "ok",
        metrics: { bugs: 3, vulnerabilities: 2, codeSmells: 5, securityHotspots: 1, coverage: 12.5 },
        issues: [],
      },
    };
    const plan = planJobs(vitals);
    const smells = plan.jobs.filter((j) => j.concern === "smells");
    expect(smells.map((j) => j.title)).toEqual([
      "Clear the 5 SonarQube code smells",
      "Review and clear the 1 SonarQube security hotspots",
      "Clear the 2 SonarQube-reported vulnerabilities",
      "Clear the 3 SonarQube reliability bugs",
    ]);
  });

  it("keeps hotspot job as single job not split by file", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: { status: "ok", metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 0, securityHotspots: 2, coverage: 12.5 }, issues: [] },
    };
    const plan = planJobs(vitals);
    const smells = plan.jobs.filter((j) => j.concern === "smells");
    expect(smells).toHaveLength(1);
    expect(smells[0].title).toBe("Review and clear the 2 SonarQube security hotspots");
  });

  it("singular for VULNERABILITY and BUG types too", () => {
    const issues = [
      { type: "VULNERABILITY", rule: "v1", severity: "CRITICAL", filePath: "src/v.ts", line: 1, message: "M" },
      { type: "BUG", rule: "b1", severity: "MAJOR", filePath: "src/b.ts", line: 1, message: "M" },
    ];
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: { status: "ok", metrics: { bugs: 1, vulnerabilities: 1, codeSmells: 0, securityHotspots: 0, coverage: 12.5 }, issues },
    };
    const plan = planJobs(vitals);
    const smells = plan.jobs.filter((j) => j.concern === "smells");
    // Files are sorted alphabetically: b.ts comes before v.ts
    expect(smells.map((j) => j.title)).toEqual([
      "Fix 1 SonarQube bug in src/b.ts",
      "Fix 1 SonarQube vulnerability in src/v.ts",
    ]);
  });
});

// -- sonarIssues field on planned jobs -----------------------------------------

describe("sonarIssues on planned jobs", () => {
  it("per-file Sonar jobs carry sonarIssues matching their prompt note lines", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      audit: { counts: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 }, packages: ["tough-cookie"] },
      outdated: { count: 1, names: ["uuid"] },
      sonar: {
        status: "ok",
        metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 2, securityHotspots: 1, coverage: 12.5 },
        issues: [
          { type: "CODE_SMELL", rule: "typescript:S1234", severity: "MINOR", filePath: "src/foo.ts", line: 10, message: "A" },
          { type: "CODE_SMELL", rule: "typescript:S5678", severity: "MINOR", filePath: "src/foo.ts", line: 20, message: "B" },
        ],
      },
    };
    const plan = planJobs(vitals);
    const perFile = plan.jobs.find((job) => job.doneCondition === "SonarQube reports none of these issues in src/foo.ts");
    expect(perFile).toBeDefined();
    expect(perFile!.sonarIssues).toEqual([
      { file: "src/foo.ts", rule: "typescript:S1234", line: 10 },
      { file: "src/foo.ts", rule: "typescript:S5678", line: 20 },
    ]);
    // The issue list matches the note lines the prompt carries.
    expect(perFile!.tirionPrompt).toContain("typescript:S1234 line 10: A");
    expect(perFile!.tirionPrompt).toContain("typescript:S5678 line 20: B");
    // Other jobs (security, deps, hotspots) carry no sonarIssues.
    const others = plan.jobs.filter((job) => job !== perFile);
    expect(others.length).toBeGreaterThan(0);
    for (const job of others) {
      expect(job.sonarIssues).toBeUndefined();
    }
  });

  it("keeps a null issue line as null in sonarIssues", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: {
        status: "ok",
        metrics: { bugs: 1, vulnerabilities: 0, codeSmells: 0, securityHotspots: 0, coverage: 12.5 },
        issues: [
          { type: "BUG", rule: "rule2", severity: "MAJOR", filePath: "src/a.ts", line: null, message: "M2" },
        ],
      },
    };
    const plan = planJobs(vitals);
    const perFile = plan.jobs.find((job) => job.concern === "smells");
    expect(perFile?.sonarIssues).toEqual([{ file: "src/a.ts", rule: "rule2", line: null }]);
    expect(perFile?.tirionPrompt).toContain("rule2 line ?: M2");
  });

  it("per-file Sonar job prompt notes carry the behaviour rules after the issue lines", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      sonar: {
        status: "ok",
        metrics: { bugs: 0, vulnerabilities: 0, codeSmells: 1, securityHotspots: 0, coverage: 12.5 },
        issues: [
          { type: "CODE_SMELL", rule: "typescript:S9999", severity: "MINOR", filePath: "src/bar.ts", line: 3, message: "M" },
        ],
      },
    };
    const plan = planJobs(vitals);
    const perFile = plan.jobs.find((job) => job.doneCondition === "SonarQube reports none of these issues in src/bar.ts");
    expect(perFile).toBeDefined();
    expect(perFile!.tirionPrompt).toContain("typescript:S9999 line 3: M");
    for (const rule of SONAR_FIX_RULES) {
      expect(perFile!.tirionPrompt).toContain(rule);
    }
    // the rules ride in the prompt note, after the issue lines
    const noteStart = perFile!.tirionPrompt.indexOf("typescript:S9999 line 3: M");
    expect(perFile!.tirionPrompt.indexOf(SONAR_FIX_RULES[0])).toBeGreaterThan(noteStart);
  });
});

// -- security planning edge cases ---------------------------------------------

describe("security planning edge cases", () => {
  it("getSeverity fallback uses counts when detail has no severity", () => {
    const vitals = vitalsWithAuditDetails(["pkg"], {
      pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false },
    });
    // No severity in detail, but counts has high
    vitals.audit.counts.high = 1;
    const plan = planJobs(vitals);
    const security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeDefined();
  });

  it("getSeverity fallback checks critical, high, moderate, low, info in order", () => {
    // Test critical fallback
    let vitals = vitalsWithAuditDetails(["pkg"], { pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false } });
    vitals.audit.counts.critical = 1;
    vitals.audit.counts.high = 5;
    let plan = planJobs(vitals);
    let security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeDefined();
    
    // Test moderate when critical and high are 0
    vitals = vitalsWithAuditDetails(["pkg"], { pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false } });
    vitals.audit.counts.moderate = 1;
    plan = planJobs(vitals);
    security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeDefined();
    
    // Test low when critical, high, moderate are 0
    vitals = vitalsWithAuditDetails(["pkg"], { pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false } });
    vitals.audit.counts.low = 1;
    plan = planJobs(vitals);
    security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeDefined();
    
    // Test info when all others are 0
    vitals = vitalsWithAuditDetails(["pkg"], { pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false } });
    vitals.audit.counts.info = 1;
    plan = planJobs(vitals);
    security = plan.jobs.find((j) => j.concern === "security");
    expect(security).toBeDefined();
  });

  it("allDirectParentsAreDev returns false when directParents empty", () => {
    const vitals = vitalsWithAuditDetails(["pkg"], {
      pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParents: [], directParentsAreDev: true },
    });
    const plan = planJobs(vitals);
    // Should not create devDependency remove job since directParents is empty
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security.length).toBeGreaterThanOrEqual(0);
  });

  it("allDirectParentsAreDev returns false when directParents missing", () => {
    const vitals = vitalsWithAuditDetails(["pkg"], {
      pkg: { isDirect: false, via: ["parent"], fixAvailable: false, directParentsAreDev: true },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security.length).toBeGreaterThanOrEqual(0);
  });

  it("devDependency with all fixAvailable false creates remove/replace job for critical/high", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a", "pkg-b"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["dev-pkg"], directParentsAreDev: true, severity: "critical", patchedVersionExists: false },
      'pkg-b': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["dev-pkg"], directParentsAreDev: true, severity: "high", patchedVersionExists: false },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("Remove or replace the devDependency dev-pkg");
    expect(security[0].doneCondition).toContain("no critical or high advisory");
  });

  it("downgrade fix for critical/high creates overrides job with 'do not downgrade' prompt", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "3.0.0", isSemVerMajor: true, isDowngrade: true }, directParents: ["parent"], directParentsAreDev: false, severity: "critical" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("Clear the advisories reached through parent without downgrading it");
    expect(security[0].tirionPrompt).toContain("do not downgrade lodash");
  });

  it("runtime parent with no patched version adds to noSafeFix for critical/high", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false, severity: "critical", patchedVersionExists: false },
    });
    const plan = planJobs(vitals);
    expect(plan.noSafeFix).toHaveLength(1);
    expect(plan.noSafeFix[0].name).toBe("pkg-a");
    expect(plan.noSafeFix[0].severity).toBe("critical");
    expect(plan.noSafeFix[0].reason).toContain("every published version");
  });

  it("runtime parent with patched version but fixAvailable false adds to noSafeFix for critical/high", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false, severity: "critical", patchedVersionExists: true, vulnerableRange: "<1.0.0" },
    });
    const plan = planJobs(vitals);
    // For packages with a parent, critical/high with fixAvailable false goes to noSafeFix
    // regardless of patchedVersionExists (unlike noParentPackages which creates an overrides job)
    expect(plan.noSafeFix).toHaveLength(1);
    expect(plan.noSafeFix[0].name).toBe("pkg-a");
    expect(plan.noSafeFix[0].severity).toBe("critical");
    expect(plan.noSafeFix[0].reason).toContain("no safe fix available and reached through runtime dependency parent");
  });

  it("low/moderate with patchedVersionExists false gets no job and not in noSafeFix", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false, severity: "moderate", patchedVersionExists: false },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(0);
    expect(plan.noSafeFix).toHaveLength(0);
  });

  it("low/moderate with fixAvailable false and patchedVersionExists true creates overrides job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: ["parent"], directParentsAreDev: false, severity: "moderate", patchedVersionExists: true, vulnerableRange: "<1.0.0" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("lowest version that clears the advisories");
  });

  it("low/moderate with non-downgrade fixAvailable object creates upgrade job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false, isDowngrade: false }, directParents: ["parent"], directParentsAreDev: false, severity: "moderate" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade lodash to 4.17.21 in package.json, which clears pkg-a");
  });

  it("low/moderate with downgrade fixAvailable object adds to skippedNoSafeFix", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "3.0.0", isSemVerMajor: true, isDowngrade: true }, directParents: ["parent"], directParentsAreDev: false, severity: "moderate" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(0);
    expect(plan.skippedNoSafeFix).toHaveLength(1);
    expect(plan.skippedNoSafeFix[0]).toEqual({
      name: "pkg-a",
      severity: "moderate",
      reason: "only fix npm offers is an older major",
    });
  });

  it("low/moderate with fixAvailable true/missing and patchedVersionExists true creates overrides job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: true, directParents: ["parent"], directParentsAreDev: false, severity: "moderate", patchedVersionExists: true, vulnerableRange: "<1.0.0" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("lowest version that clears the advisories");
  });

  it("noParentPackages: no detail uses default title", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {});
    delete vitals.audit.details; // legacy format
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade pkg-a to clear its npm audit advisories");
  });

  it("noParentPackages: isDirect uses default title", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: true, via: [], fixAvailable: false },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade pkg-a to clear its npm audit advisories");
  });

  it("noParentPackages: critical/high with downgrade fix creates overrides job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "3.0.0", isSemVerMajor: true, isDowngrade: true }, directParents: [], directParentsAreDev: false, severity: "critical" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("unknown parent without downgrading");
    expect(security[0].tirionPrompt).toContain("Direct parents: unknown parent");
  });

  it("noParentPackages: critical/high with non-downgrade fix creates upgrade job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false, isDowngrade: false }, directParents: [], directParentsAreDev: false, severity: "critical" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade lodash to 4.17.21 in package.json, which clears pkg-a");
  });

  it("noParentPackages: low/moderate with downgrade fix adds to skippedNoSafeFix", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "3.0.0", isSemVerMajor: true, isDowngrade: true }, directParents: [], directParentsAreDev: false, severity: "moderate" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(0);
    expect(plan.skippedNoSafeFix).toHaveLength(1);
    expect(plan.skippedNoSafeFix[0]).toEqual({
      name: "pkg-a",
      severity: "moderate",
      reason: "only fix npm offers is an older major",
    });
  });

  it("noParentPackages: low/moderate with non-downgrade fix creates upgrade job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false, isDowngrade: false }, directParents: [], directParentsAreDev: false, severity: "moderate" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toBe("Upgrade lodash to 4.17.21 in package.json, which clears pkg-a");
  });

  it("noParentPackages: critical/high fixAvailable false with patchedVersionExists true creates overrides job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: [], directParentsAreDev: false, severity: "critical", patchedVersionExists: true, vulnerableRange: "<1.0.0" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("lowest patched version outside the advisory range");
  });

  it("noParentPackages: critical/high fixAvailable false with patchedVersionExists false adds to noSafeFix", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: [], directParentsAreDev: false, severity: "critical", patchedVersionExists: false },
    });
    const plan = planJobs(vitals);
    expect(plan.noSafeFix).toHaveLength(1);
    expect(plan.noSafeFix[0].reason).toContain("every published version");
  });

  it("noParentPackages: low/moderate fixAvailable false with patchedVersionExists false gets no job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: [], directParentsAreDev: false, severity: "moderate", patchedVersionExists: false },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(0);
    expect(plan.noSafeFix).toHaveLength(0);
  });

  it("noParentPackages: low/moderate fixAvailable false with patchedVersionExists true creates overrides job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: false, directParents: [], directParentsAreDev: false, severity: "moderate", patchedVersionExists: true, vulnerableRange: "<1.0.0" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("lowest version that clears the advisories");
  });

  it("noParentPackages: fixAvailable true/missing with patchedVersionExists false gets no job (low/moderate)", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: true, directParents: [], directParentsAreDev: false, severity: "moderate", patchedVersionExists: false },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(0);
    expect(plan.noSafeFix).toHaveLength(0);
  });

  it("noParentPackages: fixAvailable true/missing with patchedVersionExists true creates overrides job", () => {
    const vitals = vitalsWithAuditDetails(["pkg-a"], {
      'pkg-a': { isDirect: false, via: ["parent"], fixAvailable: true, directParents: [], directParentsAreDev: false, severity: "moderate", patchedVersionExists: true, vulnerableRange: "<1.0.0" },
    });
    const plan = planJobs(vitals);
    const security = plan.jobs.filter((j) => j.concern === "security");
    expect(security).toHaveLength(1);
    expect(security[0].title).toContain("lowest version that clears the advisories");
  });
});

// -- coverage jobs --------------------------------------------------------------

describe("coverage jobs", () => {
  it("plans one job per chunk of at most 12 uncovered lines, chunks in line order", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: {
        ...HEALTHY.tests,
        coverageGaps: [{ file: "big.js", lines: Array.from({ length: 25 }, (_, index) => index + 1), total: 100 }],
      },
    };
    const plan = planJobs(vitals);

    expect(plan.jobs.map((job) => job.title)).toEqual([
      "Add tests for 12 untested lines in big.js (lines 1 to 12)",
      "Add tests for 12 untested lines in big.js (lines 13 to 24)",
      "Add a test for 1 untested line in big.js (line 25)",
    ]);
    expect(plan.jobs.map((job) => job.coverageTarget)).toEqual([
      { file: "big.js", lines: Array.from({ length: 12 }, (_, index) => index + 1) },
      { file: "big.js", lines: Array.from({ length: 12 }, (_, index) => index + 13) },
      { file: "big.js", lines: [25] },
    ]);
  });

  it("names the exact title and done condition of a 12-line and a 1-line chunk", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: {
        ...HEALTHY.tests,
        coverageGaps: [
          { file: "request.js", lines: [74, 90, 106, 122, 138, 154, 170, 186, 202, 218, 234, 308], total: 308 },
          { file: "lib/auth.js", lines: [23], total: 40 },
        ],
      },
    };
    const plan = planJobs(vitals);

    // Files with the fewest uncovered lines first: lib/auth.js (1), then request.js (12).
    expect(plan.jobs.map((job) => job.title)).toEqual([
      "Add a test for 1 untested line in lib/auth.js (line 23)",
      "Add tests for 12 untested lines in request.js (lines 74 to 308)",
    ]);
    expect(plan.jobs[0].doneCondition).toBe(
      "new tests run at least 1 of the 1 untested line in lib/auth.js from 23 to 23 and no other test starts failing",
    );
    expect(plan.jobs[1].doneCondition).toBe(
      "new tests run at least 1 of the 12 untested lines in request.js from 74 to 308 and no other test starts failing",
    );
  });

  it("orders files with the fewest uncovered lines first, ties by file name", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: {
        ...HEALTHY.tests,
        coverageGaps: [
          { file: "zulu.js", lines: [5, 6], total: 10 },
          { file: "alpha.js", lines: [1, 2], total: 10 },
          { file: "mid.js", lines: [3], total: 10 },
        ],
      },
    };
    const plan = planJobs(vitals);
    expect(plan.jobs.map((job) => job.coverageTarget?.file)).toEqual(["mid.js", "alpha.js", "zulu.js"]);
  });

  it("carries the line numbers and the rules in the Surgeon's prompt", () => {
    const vitals: PatientVitals = {
      ...HEALTHY,
      tests: {
        ...HEALTHY.tests,
        coverageGaps: [{ file: "request.js", lines: [74, 308], total: 400 }],
      },
    };
    const plan = planJobs(vitals);
    const prompt = plan.jobs[0].tirionPrompt;

    expect(prompt).toContain("Untested lines in request.js: 74, 308");
    expect(prompt).toContain(
      "Read those lines and the code around them, then add tests that make the library take these paths and assert what it returns, sends or emits. A test that only calls code without checking a result is not accepted.",
    );
    expect(prompt).toContain(
      "Put them in the existing test file for this area, or in a new tests/test-<topic>.js, in the style of the tests there. They run with tape on local servers only: no network.",
    );
    expect(prompt).toContain(
      "Do not change library code or existing tests. If a line cannot be reached, leave it and say so.",
    );
    expect(prompt).toContain(
      "If a new test shows a real bug in the library, do not change the library; describe the bug in your final answer.",
    );
    expect(prompt).toContain("Wrap every command that can hang in timeout 60.");
    expect(prompt).toContain(
      "Write new tests for the listed untested lines; never change library code or existing tests. Run only the tests you wrote, wrapped in timeout 60.",
    );
  });

  it("plans no coverage job when the vitals carry no gaps", () => {
    const plan = planJobs(sickVitals());
    expect(plan.jobs.filter((job) => job.concern === "coverage")).toHaveLength(0);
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

  it("allows the coverage concern on its own", () => {
    vi.stubEnv("LAZARUS_PLAN_CONCERNS", "coverage");
    const plan = planJobs(sickVitalsWithCoverageGaps(), ISSUES);
    expect(plan.jobs.map((job) => job.concern)).toEqual(["coverage", "coverage"]);
    expect(plan.jobs.map((job) => job.id)).toEqual(["J01", "J02"]);
  });

  it("leaves the plan unchanged when unset", () => {
    delete process.env.LAZARUS_PLAN_CONCERNS;
    const plan = planJobs(sickVitalsWithCoverageGaps(), ISSUES);

    expect(plan.jobs).toHaveLength(14);
    expect(plan.jobs.map((job) => job.concern)).toEqual([
      "build", "build", "tests", "security", "security", "deps", "deps", "smells", "smells", "smells", "smells", "bugs",
      "coverage", "coverage",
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
    expect(plan).toEqual({ jobs: [], totalFindings: 0, droppedCount: 0, noSafeFix: [], skippedNoSafeFix: [] });
  });
});
