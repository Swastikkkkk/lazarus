import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildVitals,
  chooseBuildScript,
  fetchSonarMetrics,
  fetchSonarIssues,
  parseAudit,
  parseFailedTestNames,
  parseFailedTestGroups,
  parseLcovGaps,
  parseOutdated,
  parseTestOutput,
  parseVersionRange,
  patientCheckoutPath,
  patientInstallCommand,
  patientTestCommand,
  readCommandTimeoutMinutes,
  repoNameFromUrl,
  runCommand,
  COMMAND_TIMEOUT_KILL_GRACE_MS,
  DEFAULT_COMMAND_TIMEOUT_MINUTES,
  TRIAGE_STEPS,
  markAuditDowngrades,
  findDirectParentsByEffects,
  findDirectParents,
  compareVersions,
  versionSatisfiesRange,
  checkPatchedVersionExists,
  fillPatchedVersionExists,
  type CommandOutcome,
  type CommandRunner,
  type AuditDetail,
  type AuditResult,
} from "../../src/agents/triage.js";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";
import { JsonlLogger } from "../../src/log/jsonl-logger.js";

// The real setTimeout, captured before any test installs fake timers: the
// command time limit tests fake the clock but still wait real milliseconds
// for child processes to start and to die.
const realSetTimeout = globalThis.setTimeout;
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    realSetTimeout(resolve, ms);
  });

// Waits real milliseconds for a file a child process writes when it is up.
const waitForFile = async (file: string, attempts = 200): Promise<boolean> => {
  for (let i = 0; i < attempts; i++) {
    try {
      await fs.stat(file);
      return true;
    } catch {
      await sleep(20);
    }
  }
  return false;
};

let tmpDir: string;
let previousOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-triage-"));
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

// -- fixtures ----------------------------------------------------------------

/** npm >= 7 `npm audit --json`: vulnerabilities keyed by package, counts in metadata. */
const AUDIT_V2_WITH_METADATA = JSON.stringify({
  vulnerabilities: {
    "tough-cookie": {
      name: "tough-cookie",
      severity: "high",
      via: [{ source: 1094164, title: "Prototype pollution", severity: "high" }, "form-data"],
    },
    "form-data": {
      name: "form-data",
      severity: "critical",
      via: [{ source: 1094165, title: "Unsafe random", severity: "critical" }],
    },
    "har-validator": {
      name: "har-validator",
      severity: "low",
      via: ["tough-cookie"],
    },
  },
  metadata: { vulnerabilities: { info: 0, low: 1, moderate: 2, high: 1, critical: 1, total: 5 } },
});

/** npm >= 7 with fixAvailable, isDirect, and transitive via chains. */
const AUDIT_V2_WITH_DETAILS = JSON.stringify({
  vulnerabilities: {
    "lodash": {
      name: "lodash",
      severity: "high",
      direct: true,
      via: [{ source: 1001, title: "Prototype pollution", severity: "high" }],
      fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false },
    },
    "elliptic": {
      name: "elliptic",
      severity: "critical",
      direct: false,
      nodes: ["browserify", "elliptic"],
      via: [{ source: 1002, title: "ECDSA signature malleability", severity: "critical" }, "browserify"],
      fixAvailable: { name: "browserify", version: "17.0.0", isSemVerMajor: true },
    },
    "browserify": {
      name: "browserify",
      severity: "moderate",
      direct: false,
      nodes: ["browserify"],
      via: [{ source: 1003, title: "Prototype pollution", severity: "moderate" }],
      fixAvailable: false,
    },
    "deep-package": {
      name: "deep-package",
      severity: "low",
      direct: false,
      nodes: ["a", "b", "c", "d", "deep-package"],
      via: [{ source: 1004, title: "Some vulnerability", severity: "low" }, "a", "b", "c", "d"],
      fixAvailable: true,
    },
  },
  metadata: { vulnerabilities: { info: 0, low: 1, moderate: 1, high: 1, critical: 1, total: 4 } },
});

/** Same shape, no metadata: counts must be computed from the vulnerabilities. */
const AUDIT_V2_WITHOUT_METADATA = JSON.stringify({
  vulnerabilities: {
    "tough-cookie": { severity: "high", via: [{ source: 1, severity: "high" }] },
    "har-validator": { severity: "low", via: ["tough-cookie"] },
  },
});

/**
 * The browserify-istanbul chain as npm audit listed it in night-50571034686:
 * babel-traverse carries the advisory objects, so it alone gets a details
 * entry; istanbul-lib-instrument, babel-template and browserify-istanbul are
 * listed under vulnerabilities but only "via" their dependencies.
 */
const AUDIT_CHAIN_FORK = JSON.stringify({
  vulnerabilities: {
    "babel-traverse": {
      name: "babel-traverse",
      severity: "critical",
      isDirect: false,
      via: [
        {
          source: 1097087,
          name: "babel-traverse",
          dependency: "babel-traverse",
          title: "babel-traverse is vulnerable through its dependency chain",
          range: "<7.23.2",
          severity: "critical",
        },
      ],
      effects: ["babel-template", "istanbul-lib-instrument"],
      range: "<7.23.2",
      nodes: ["node_modules/babel-traverse"],
      fixAvailable: { name: "browserify-istanbul", version: "2.0.0", isSemVerMajor: true },
    },
    "babel-template": {
      name: "babel-template",
      severity: "critical",
      isDirect: false,
      via: ["babel-traverse"],
      effects: ["istanbul-lib-instrument"],
      range: "*",
      nodes: ["node_modules/babel-template"],
      fixAvailable: false,
    },
    "istanbul-lib-instrument": {
      name: "istanbul-lib-instrument",
      severity: "critical",
      isDirect: false,
      via: ["babel-traverse"],
      effects: ["browserify-istanbul"],
      range: "<=1.10.2",
      nodes: ["node_modules/istanbul-lib-instrument"],
      fixAvailable: false,
    },
    "browserify-istanbul": {
      name: "browserify-istanbul",
      severity: "critical",
      isDirect: true,
      via: ["istanbul-lib-instrument"],
      effects: [],
      range: "*",
      nodes: [],
      fixAvailable: false,
    },
  },
});

/** npm 6 legacy `npm audit --json`: advisories keyed by advisory id. */
const AUDIT_LEGACY = JSON.stringify({
  advisories: {
    "100": { module_name: "uuid", severity: "moderate" },
    "200": { module_name: "hoek", severity: "low" },
  },
  metadata: { vulnerabilities: { info: 0, low: 1, moderate: 1, high: 0, critical: 0, total: 2 } },
});

const OUTDATED_JSON = JSON.stringify({
  uuid: { current: "3.4.0", wanted: "3.4.0", latest: "11.1.0" },
  "form-data": { current: "2.5.1", wanted: "2.5.1", latest: "4.0.4" },
});

const SONAR_MEASURES = {
  component: {
    measures: [
      { metric: "bugs", value: "3" },
      { metric: "vulnerabilities", value: "1" },
      { metric: "code_smells", value: "104" },
      { metric: "security_hotspots", value: "2" },
      { metric: "coverage", value: "12.5" },
    ],
  },
};

const NIGHT_ENV = {
  TARGET_REPO_URL: "https://github.com/Swastikkkkk/request.git",
  TARGET_BRANCH: "master",
  SONAR_TOKEN: "test-token",
  SONAR_ORGANIZATION: "test-org",
  SONAR_PROJECT_KEY_PATIENT: "test-org_request",
};

const FIXED_NOW = () => new Date("2026-12-19T21:04:11.532Z");

// -- fake runners ------------------------------------------------------------

/** A runner that records every command and answers from a keyed table. */
function fakeRunner(
  responses: Record<string, CommandOutcome>,
  calls: string[] = [],
): CommandRunner {
  return async (file, args) => {
    const key = [file, ...args].join(" ");
    calls.push(key);
    const outcome = responses[key];
    if (outcome === undefined) {
      throw new Error(`unexpected command: ${key}`);
    }
    return outcome;
  };
}

const PLAIN_RESPONSES: Record<string, CommandOutcome> = {
  "npm install": { exitCode: 0, stdout: "", stderr: "" },
  "npm ci": { exitCode: 0, stdout: "", stderr: "" },
  "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
  "npm test -- --coverage": { exitCode: 0, stdout: "Tests  3 passed (3)\n", stderr: "" },
  "npm audit --json": { exitCode: 0, stdout: AUDIT_V2_WITH_METADATA, stderr: "" },
  "npm outdated --json": { exitCode: 1, stdout: OUTDATED_JSON, stderr: "" },
};

/** A fetch that records calls and answers from one fixture body. */
function fakeFetch(body: unknown, status = 200) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  });
  return { impl, calls };
}

async function writePatient(scripts: Record<string, string> | null, withLockfile = false): Promise<string> {
  const repoPath = path.join(tmpDir, "patient");
  await fs.mkdir(repoPath, { recursive: true });
  if (scripts !== null) {
    await fs.writeFile(path.join(repoPath, "package.json"), JSON.stringify({ name: "patient", scripts }), "utf8");
  }
  if (withLockfile) {
    await fs.writeFile(path.join(repoPath, "package-lock.json"), "{}", "utf8");
  }
  return repoPath;
}

function openCheckpoints() {
  return CheckpointStore.open({
    statePath: path.join(tmpDir, "state", "night.json"),
    runId: "night-test",
    now: FIXED_NOW,
    onRecoveryIssue: () => {},
  });
}

function openLogger() {
  return new JsonlLogger({ runsDir: path.join(tmpDir, "runs"), now: FIXED_NOW });
}

// -- npm audit ---------------------------------------------------------------

describe("parseAudit", () => {
  it("counts by severity from metadata and lists packages with their own advisories", () => {
    const result = parseAudit(AUDIT_V2_WITH_METADATA);

    expect(result.counts).toEqual({ info: 0, low: 1, moderate: 2, high: 1, critical: 1 });
    // har-validator is only vulnerable through tough-cookie: no advisory of its own
    expect(result.packages).toEqual(["form-data", "tough-cookie"]);
  });

  it("computes counts from the vulnerabilities when there is no metadata", () => {
    const result = parseAudit(AUDIT_V2_WITHOUT_METADATA);

    expect(result.counts).toEqual({ info: 0, low: 0, moderate: 0, high: 1, critical: 0 });
    expect(result.packages).toEqual(["tough-cookie"]);
  });

  it("reads the npm 6 legacy advisories format", () => {
    const withMetadata = parseAudit(AUDIT_LEGACY);
    expect(withMetadata.counts).toEqual({ info: 0, low: 1, moderate: 1, high: 0, critical: 0 });
    expect(withMetadata.packages).toEqual(["hoek", "uuid"]);

    const withoutMetadata = parseAudit('{"advisories":{"300":{"module_name":"qs","severity":"high"}}}');
    expect(withoutMetadata.counts).toEqual({ info: 0, low: 0, moderate: 0, high: 1, critical: 0 });
    expect(withoutMetadata.packages).toEqual(["qs"]);
  });

  it("treats empty and unparseable output as zero findings", () => {
    expect(parseAudit("")).toEqual({ counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] });
    expect(parseAudit("npm error lockfile required")).toEqual({
      counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
      packages: [],
    });
    expect(parseAudit("[]")).toEqual({ counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] });
  });

  it("returns zero findings when parsed is not an object", () => {
    // Tests the branch: if (typeof parsed !== "object" || parsed === null)
    expect(parseAudit("42")).toEqual({ counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] });
    expect(parseAudit("true")).toEqual({ counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] });
    expect(parseAudit("null")).toEqual({ counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] });
  });

  it("returns zero findings when neither vulnerabilities nor advisories present", () => {
    // Tests the final fallback return in parseAudit
    expect(parseAudit('{"metadata":{"vulnerabilities":{"info":0}}}')).toEqual({
      counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
      packages: [],
    });
  });

  it("returns details for npm >= 7 vulnerabilities format with fixAvailable and isDirect", () => {
    const result = parseAudit(AUDIT_V2_WITH_DETAILS);

    expect(result.counts).toEqual({ info: 0, low: 1, moderate: 1, high: 1, critical: 1 });
    expect(result.packages).toEqual(["browserify", "deep-package", "elliptic", "lodash"]);
    expect(result.details).toBeDefined();

    // Direct dependency with fixAvailable object - no effects field so directParents is empty
    expect(result.details?.lodash).toEqual({
      isDirect: true,
      via: [],
      fixAvailable: { name: "lodash", version: "4.17.21", isSemVerMajor: false },
      directParents: [],
      directParentsAreDev: false,
      severity: "high",
      vulnerableRange: "*",
      patchedVersionExists: "unknown",
    });

    // Transitive with fixAvailable object pointing to parent - no effects field
    expect(result.details?.elliptic).toEqual({
      isDirect: false,
      via: ["browserify"],
      fixAvailable: { name: "browserify", version: "17.0.0", isSemVerMajor: true },
      directParents: [],
      directParentsAreDev: false,
      severity: "critical",
      vulnerableRange: "*",
      patchedVersionExists: "unknown",
    });

    // Transitive with fixAvailable false - no effects field
    expect(result.details?.browserify).toEqual({
      isDirect: false,
      via: [],
      fixAvailable: false,
      directParents: [],
      directParentsAreDev: false,
      severity: "moderate",
      vulnerableRange: "*",
      patchedVersionExists: "unknown",
    });

    // Transitive with fixAvailable true (boolean) - no effects field
    expect(result.details?.['deep-package']).toEqual({
      isDirect: false,
      via: ["a", "b", "c"], // at most 3
      fixAvailable: true,
      directParents: [],
      directParentsAreDev: false,
      severity: "low",
      vulnerableRange: "*",
      patchedVersionExists: "unknown",
    });
  });

  it("returns empty details for legacy advisories format", () => {
    const result = parseAudit(AUDIT_LEGACY);
    expect(result.details).toEqual({});
  });

  it("records each vulnerability's own severity on its audit detail", () => {
    const result = parseAudit(AUDIT_V2_WITH_DETAILS);
    expect(result.details?.lodash.severity).toBe("high");
    expect(result.details?.elliptic.severity).toBe("critical");
    expect(result.details?.browserify.severity).toBe("moderate");
    expect(result.details?.['deep-package'].severity).toBe("low");
  });

  it("records the entry's top-level range as vulnerableRange", () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "test-pkg": {
          severity: "high",
          isDirect: false,
          range: ">=1.0.0 <2.0.0",
          via: [{ source: 1, title: "Test", severity: "high" }],
          fixAvailable: false,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
    });
    const result = parseAudit(auditJson);
    expect(result.details?.['test-pkg'].vulnerableRange).toBe(">=1.0.0 <2.0.0");
  });

  it("uses entry's range when no advisory object has a range", () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "test-pkg": {
          severity: "high",
          isDirect: false,
          range: "*",
          via: [{ source: 1, title: "Test", severity: "high" }, "parent-pkg"],
          fixAvailable: false,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
    });
    const result = parseAudit(auditJson);
    expect(result.details?.['test-pkg'].vulnerableRange).toBe("*");
  });

  it("computes directParents by walking effects upward", () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "uglify-js": {
          severity: "critical",
          isDirect: false,
          range: "<=2.5.0",
          effects: ["burrito"],
          via: [{ source: 1, title: "Test", severity: "critical" }],
          fixAvailable: false,
        },
        "burrito": {
          severity: "high",
          isDirect: false,
          range: ">=0.1.2",
          effects: ["bunker"],
          via: [{ source: 2, title: "Test", severity: "high" }, "uglify-js"],
          fixAvailable: false,
        },
        "bunker": {
          severity: "high",
          isDirect: false,
          range: "*",
          effects: ["runforcover"],
          via: [{ source: 3, title: "Test", severity: "high" }, "burrito"],
          fixAvailable: false,
        },
        "runforcover": {
          severity: "high",
          isDirect: false,
          range: "*",
          effects: ["tap"],
          via: [{ source: 4, title: "Test", severity: "high" }, "bunker"],
          fixAvailable: false,
        },
        "tap": {
          severity: "high",
          isDirect: false,
          range: "0.1.1 - 1.0.7",
          effects: ["taper"],
          via: [{ source: 5, title: "Test", severity: "high" }, "runforcover"],
          fixAvailable: false,
        },
        "taper": {
          severity: "high",
          isDirect: true,
          range: "*",
          effects: [],
          via: [{ source: 6, title: "Test", severity: "high" }, "tap"],
          fixAvailable: false,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 5, critical: 1, total: 6 } },
    });
    const result = parseAudit(auditJson);
    expect(result.details?.['uglify-js'].directParents).toEqual(["taper"]);
    expect(result.details?.['burrito'].directParents).toEqual(["taper"]);
    expect(result.details?.['bunker'].directParents).toEqual(["taper"]);
    expect(result.details?.['runforcover'].directParents).toEqual(["taper"]);
    expect(result.details?.['tap'].directParents).toEqual(["taper"]);
    expect(result.details?.['taper'].directParents).toEqual(["taper"]);
  });

  it("guards against cycles in effects walk", () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "pkg-a": {
          severity: "high",
          isDirect: false,
          range: "*",
          effects: ["pkg-b"],
          via: [{ source: 1, title: "Test", severity: "high" }],
          fixAvailable: false,
        },
        "pkg-b": {
          severity: "high",
          isDirect: false,
          range: "*",
          effects: ["pkg-a"],
          via: [{ source: 2, title: "Test", severity: "high" }, "pkg-a"],
          fixAvailable: false,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 2, critical: 0, total: 2 } },
    });
    const result = parseAudit(auditJson);
    // Both should have empty directParents due to cycle
    expect(result.details?.['pkg-a'].directParents).toEqual([]);
    expect(result.details?.['pkg-b'].directParents).toEqual([]);
  });

  it("records effect name when not in vulnerabilities map", () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "elliptic": {
          severity: "low",
          isDirect: false,
          range: "*",
          effects: ["browserify-sign", "create-ecdh"],
          via: [{ source: 1, title: "Test", severity: "low" }],
          fixAvailable: true,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 1, moderate: 0, high: 0, critical: 0, total: 1 } },
    });
    const result = parseAudit(auditJson);
    expect(result.details?.['elliptic'].directParents).toEqual(["browserify-sign", "create-ecdh"]);
  });

  it("records every listed package, via-only ones included, in audit.chain and keeps details for own-advisory packages only", () => {
    const result = parseAudit(AUDIT_CHAIN_FORK);

    // Only babel-traverse carries advisory objects of its own: details stay exactly as they were.
    expect(result.packages).toEqual(["babel-traverse"]);
    expect(result.counts).toEqual({ info: 0, low: 0, moderate: 0, high: 0, critical: 1 });
    expect(result.details).toEqual({
      "babel-traverse": {
        isDirect: false,
        via: [],
        fixAvailable: { name: "browserify-istanbul", version: "2.0.0", isSemVerMajor: true },
        directParents: ["browserify-istanbul"],
        directParentsAreDev: false,
        severity: "critical",
        vulnerableRange: "<7.23.2",
        patchedVersionExists: "unknown",
      },
    });
    // The chain records all four packages, via-only ones included.
    expect(result.chain).toEqual({
      "babel-traverse": {
        severity: "critical",
        range: "<7.23.2",
        effects: ["babel-template", "istanbul-lib-instrument"],
        isDirect: false,
        viaOnly: false,
        fixAvailable: { name: "browserify-istanbul", version: "2.0.0", isSemVerMajor: true },
      },
      "babel-template": {
        severity: "critical",
        range: "*",
        effects: ["istanbul-lib-instrument"],
        isDirect: false,
        viaOnly: true,
        fixAvailable: false,
      },
      "istanbul-lib-instrument": {
        severity: "critical",
        range: "<=1.10.2",
        effects: ["browserify-istanbul"],
        isDirect: false,
        viaOnly: true,
        fixAvailable: false,
      },
      "browserify-istanbul": {
        severity: "critical",
        range: "*",
        effects: [],
        isDirect: true,
        viaOnly: true,
        fixAvailable: false,
      },
    });
  });
});

// -- markAuditDowngrades ----------------------------------------------------

describe("markAuditDowngrades", () => {
  const baseAudit: AuditResult = {
    counts: { info: 0, low: 0, moderate: 1, high: 0, critical: 0 },
    packages: ["nyc", "karma"],
    details: {
      nyc: { isDirect: false, via: ["parent"], fixAvailable: { name: "nyc", version: "3.1.0", isSemVerMajor: false } },
      karma: { isDirect: false, via: ["parent"], fixAvailable: { name: "karma", version: "6.4.4", isSemVerMajor: false } },
    },
  };

  it("marks nyc ^14.1.1 with fix 3.1.0 as a downgrade", () => {
    const packageJson = { dependencies: { nyc: "^14.1.1" } };
    const result = markAuditDowngrades(baseAudit, packageJson);
    expect(result.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false, isDowngrade: true });
    expect(result.details?.karma.fixAvailable).toEqual({ name: "karma", version: "6.4.4", isSemVerMajor: false });
  });

  it("does not mark karma ^3.0.0 with fix 6.4.4 as a downgrade", () => {
    const packageJson = { dependencies: { karma: "^3.0.0" } };
    const result = markAuditDowngrades(baseAudit, packageJson);
    expect(result.details?.karma.fixAvailable).toEqual({ name: "karma", version: "6.4.4", isSemVerMajor: false });
    expect(result.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false });
  });

  it("does not mark missing package as downgrade", () => {
    const packageJson = { dependencies: { other: "^1.0.0" } };
    const result = markAuditDowngrades(baseAudit, packageJson);
    expect(result.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false });
    expect(result.details?.karma.fixAvailable).toEqual({ name: "karma", version: "6.4.4", isSemVerMajor: false });
  });

  it("does not mutate input when packageJson is garbage (null)", () => {
    const result = markAuditDowngrades(baseAudit, null);
    expect(result).toBe(baseAudit);
    expect(baseAudit.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false });
  });

  it("does not mutate input when packageJson is garbage (string)", () => {
    const result = markAuditDowngrades(baseAudit, "not an object");
    expect(result).toBe(baseAudit);
    expect(baseAudit.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false });
  });

  it("does not mutate input when packageJson is garbage (array)", () => {
    const result = markAuditDowngrades(baseAudit, []);
    expect(result).toBe(baseAudit);
    expect(baseAudit.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false });
  });

  it("returns same object when no changes needed", () => {
    const packageJson = { dependencies: { nyc: "^1.0.0" } };
    const result = markAuditDowngrades(baseAudit, packageJson);
    expect(result).toBe(baseAudit);
  });

  it("looks up in devDependencies, peerDependencies, optionalDependencies", () => {
    const packageJson = { devDependencies: { nyc: "^14.1.1" } };
    const result = markAuditDowngrades(baseAudit, packageJson);
    expect(result.details?.nyc.fixAvailable).toEqual({ name: "nyc", version: "3.1.0", isSemVerMajor: false, isDowngrade: true });
  });

  it("handles unparsable versions gracefully", () => {
    const audit: AuditResult = {
      counts: { info: 0, low: 0, moderate: 1, high: 0, critical: 0 },
      packages: ["pkg"],
      details: { pkg: { isDirect: false, via: [], fixAvailable: { name: "pkg", version: "not-a-version", isSemVerMajor: false } } },
    };
    const packageJson = { dependencies: { pkg: "^14.1.1" } };
    const result = markAuditDowngrades(audit, packageJson);
    expect(result.details?.pkg.fixAvailable).toEqual({ name: "pkg", version: "not-a-version", isSemVerMajor: false });
  });

  it("handles fixAvailable as boolean (true/false) without crashing", () => {
    const audit: AuditResult = {
      counts: { info: 0, low: 0, moderate: 1, high: 0, critical: 0 },
      packages: ["pkg"],
      details: { pkg: { isDirect: false, via: [], fixAvailable: true } },
    };
    const packageJson = { dependencies: { pkg: "^14.1.1" } };
    const result = markAuditDowngrades(audit, packageJson);
    expect(result.details?.pkg.fixAvailable).toBe(true);
  });

  it("handles missing details gracefully", () => {
    const audit: AuditResult = { counts: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 }, packages: [] };
    const packageJson = { dependencies: { nyc: "^14.1.1" } };
    const result = markAuditDowngrades(audit, packageJson);
    expect(result).toBe(audit);
  });
});

// -- parseVersionRange -------------------------------------------------------

describe("parseVersionRange", () => {
  it("parses wildcard *", () => {
    expect(parseVersionRange("*")).toEqual([{ operator: "*", version: "0.0.0" }]);
  });

  it("parses empty string", () => {
    expect(parseVersionRange("")).toEqual([{ operator: "*", version: "0.0.0" }]);
    expect(parseVersionRange("   ")).toEqual([{ operator: "*", version: "0.0.0" }]);
  });

  it("parses single upper bound <=2.5.5", () => {
    expect(parseVersionRange("<=2.5.5")).toEqual([{ operator: "<=", version: "2.5.5" }]);
  });

  it("parses single lower bound >=3.0.0", () => {
    expect(parseVersionRange(">=3.0.0")).toEqual([{ operator: ">=", version: "3.0.0" }]);
  });

  it("parses range >=1.0.0 <2.0.0", () => {
    expect(parseVersionRange(">=1.0.0 <2.0.0")).toEqual([
      { operator: ">=", version: "1.0.0" },
      { operator: "<", version: "2.0.0" },
    ]);
  });

  it("parses alternative list <1.2.3 || >=2.0.0", () => {
    expect(parseVersionRange("<1.2.3 || >=2.0.0")).toEqual([
      { operator: "<", version: "1.2.3" },
      { operator: ">=", version: "2.0.0" },
    ]);
  });

  it("parses version with prerelease tag", () => {
    expect(parseVersionRange(">=1.0.0-alpha.1")).toEqual([{ operator: ">=", version: "1.0.0-alpha.1" }]);
    expect(parseVersionRange("<2.0.0-beta.3")).toEqual([{ operator: "<", version: "2.0.0-beta.3" }]);
  });

  it("parses one-part range with prerelease like <=2.5.5 and >=3.0.0-beta.1", () => {
    expect(parseVersionRange("<=2.5.5")).toEqual([{ operator: "<=", version: "2.5.5" }]);
    expect(parseVersionRange(">=3.0.0-beta.1")).toEqual([{ operator: ">=", version: "3.0.0-beta.1" }]);
  });
});

// -- findDirectParents -------------------------------------------------------

describe("findDirectParents", () => {
  it("returns direct dependency name when isDirect is true", () => {
    const entry = { name: "lodash" };
    expect(findDirectParents(entry, [], true)).toEqual(["lodash"]);
  });

  it("returns empty array when isDirect but no name", () => {
    const entry = {};
    expect(findDirectParents(entry, [], true)).toEqual([]);
  });

  it("returns first node from nodes array when not direct", () => {
    const entry = { nodes: ["@angular/cli", "webpack", "esbuild"] };
    expect(findDirectParents(entry, [], false)).toEqual(["@angular/cli"]);
  });

  it("returns first via string when no nodes", () => {
    const entry = {};
    expect(findDirectParents(entry, ["parent1", "parent2"], false)).toEqual(["parent1"]);
  });

  it("returns empty array when no nodes and no via", () => {
    const entry = {};
    expect(findDirectParents(entry, [], false)).toEqual([]);
  });

  it("handles transitive dependencies via nodes", () => {
    const entry = { nodes: ["a", "b", "c", "d"] };
    expect(findDirectParents(entry, [], false)).toEqual(["a"]);
  });

  it("handles empty nodes array", () => {
    const entry = { nodes: [] };
    expect(findDirectParents(entry, ["fallback"], false)).toEqual(["fallback"]);
  });
});

// -- compareVersions ---------------------------------------------------------

describe("compareVersions", () => {
  it("returns 0 for equal versions", () => {
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("2.5.5", "2.5.5")).toBe(0);
  });

  it("returns negative when first version is lower", () => {
    expect(compareVersions("1.0.0", "2.0.0")).toBeLessThan(0);
    expect(compareVersions("1.2.3", "1.2.4")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.1.0")).toBeLessThan(0);
  });

  it("returns positive when first version is higher", () => {
    expect(compareVersions("2.0.0", "1.0.0")).toBeGreaterThan(0);
    expect(compareVersions("1.2.4", "1.2.3")).toBeGreaterThan(0);
    expect(compareVersions("1.1.0", "1.0.0")).toBeGreaterThan(0);
  });

  it("handles prerelease versions (ignores prerelease, compares numeric parts)", () => {
    // The implementation ignores prerelease and only compares major.minor.patch
    expect(compareVersions("1.0.0-alpha.1", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-beta.2", "1.0.0-alpha.1")).toBe(0);
    expect(compareVersions("1.0.0-rc.1", "1.0.0-beta.2")).toBe(0);
    expect(compareVersions("1.0.0-alpha.1", "2.0.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0-beta.1", "1.0.0")).toBeGreaterThan(0);
  });

  it("handles v prefix", () => {
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0", "v1.0.0")).toBe(0);
    expect(compareVersions("v2.0.0", "v1.0.0")).toBeGreaterThan(0);
  });

  it("handles missing parts (padded with zeros)", () => {
    expect(compareVersions("1", "1.0.0")).toBe(0);
    expect(compareVersions("1.2", "1.2.0")).toBe(0);
    expect(compareVersions("1", "1.0.1")).toBeLessThan(0);
  });
});

// -- versionSatisfiesRange ---------------------------------------------------

describe("versionSatisfiesRange", () => {
  it("matches wildcard *", () => {
    expect(versionSatisfiesRange("1.0.0", parseVersionRange("*"))).toBe(true);
    expect(versionSatisfiesRange("99.99.99", parseVersionRange("*"))).toBe(true);
  });

  it("matches < operator", () => {
    expect(versionSatisfiesRange("1.0.0", parseVersionRange("<2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("1.5.0", parseVersionRange("<2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.0.0", parseVersionRange("<2.0.0"))).toBe(false);
    expect(versionSatisfiesRange("2.1.0", parseVersionRange("<2.0.0"))).toBe(false);
  });

  it("matches <= operator", () => {
    expect(versionSatisfiesRange("1.0.0", parseVersionRange("<=2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.0.0", parseVersionRange("<=2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.1.0", parseVersionRange("<=2.0.0"))).toBe(false);
  });

  it("matches > operator", () => {
    expect(versionSatisfiesRange("3.0.0", parseVersionRange(">2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.1.0", parseVersionRange(">2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.0.0", parseVersionRange(">2.0.0"))).toBe(false);
    expect(versionSatisfiesRange("1.0.0", parseVersionRange(">2.0.0"))).toBe(false);
  });

  it("matches >= operator", () => {
    expect(versionSatisfiesRange("2.0.0", parseVersionRange(">=2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.1.0", parseVersionRange(">=2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("1.9.9", parseVersionRange(">=2.0.0"))).toBe(false);
  });

  it("matches != operator", () => {
    expect(versionSatisfiesRange("1.9.9", parseVersionRange("!=2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.0.1", parseVersionRange("!=2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("2.0.0", parseVersionRange("!=2.0.0"))).toBe(false);
  });

  it("matches two-part range (e.g., >=1.0.0 <2.0.0)", () => {
    expect(versionSatisfiesRange("1.0.0", parseVersionRange(">=1.0.0 <2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("1.5.0", parseVersionRange(">=1.0.0 <2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("1.9.9", parseVersionRange(">=1.0.0 <2.0.0"))).toBe(true);
    expect(versionSatisfiesRange("0.9.9", parseVersionRange(">=1.0.0 <2.0.0"))).toBe(false);
    expect(versionSatisfiesRange("2.0.0", parseVersionRange(">=1.0.0 <2.0.0"))).toBe(false);
  });

  it("parseVersionRange splits || alternatives correctly", () => {
    const ranges = parseVersionRange("<1.2.3 || >=2.0.0");
    expect(ranges.length).toBe(2);
    expect(ranges[0]).toEqual({ operator: "<", version: "1.2.3" });
    expect(ranges[1]).toEqual({ operator: ">=", version: "2.0.0" });
  });

  it("versionSatisfiesRange with || alternatives - treats all ranges as AND (version must satisfy all)", () => {
    const ranges = parseVersionRange("<1.2.3 || >=2.0.0");
    // A version must satisfy ALL ranges (AND logic) - so no version can satisfy both <1.2.3 and >=2.0.0
    expect(versionSatisfiesRange("1.0.0", ranges)).toBe(false);
    expect(versionSatisfiesRange("2.0.0", ranges)).toBe(false);
    expect(versionSatisfiesRange("3.0.0", ranges)).toBe(false);
  });

  it("handles prerelease in range (ignores prerelease in version comparison)", () => {
    // The implementation ignores prerelease, so 1.0.0-alpha.1 == 1.0.0
    expect(versionSatisfiesRange("1.0.0-alpha.1", parseVersionRange(">=1.0.0-alpha.1"))).toBe(true);
    expect(versionSatisfiesRange("1.0.0-beta.1", parseVersionRange(">=1.0.0-alpha.1"))).toBe(true);
    expect(versionSatisfiesRange("0.9.9", parseVersionRange(">=1.0.0-alpha.1"))).toBe(false);
  });
});

// -- checkPatchedVersionExists -----------------------------------------------

describe("checkPatchedVersionExists", () => {
  it("returns true when patched version exists in npm view output", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify(["1.0.0", "1.0.1", "1.1.0", "2.0.0"]),
      stderr: ""
    }));
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "lodash", ">=1.0.0 <2.0.0");
    expect(result).toBe(true);
  });

  it("returns false when no patched version exists in npm view output", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify(["1.0.0", "1.0.1"]),
      stderr: ""
    }));
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "lodash", ">=1.0.0 <2.0.0");
    // Both 1.0.0 and 1.0.1 satisfy >=1.0.0 <2.0.0, so no patched version exists
    expect(result).toBe(false);
  });

  it("returns unknown when npm view returns non-zero exit code", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 1,
      stdout: "",
      stderr: "npm error not found"
    }));
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "lodash", ">=1.0.0 <2.0.0");
    expect(result).toBe("unknown");
  });

  it("returns unknown when npm view output is not valid JSON", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: "not json output",
      stderr: ""
    }));
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "lodash", ">=1.0.0 <2.0.0");
    expect(result).toBe("unknown");
  });

  it("handles prerelease versions in range", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify(["1.0.0-alpha.1", "1.0.0-beta.1", "1.0.0"]),
      stderr: ""
    }));
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "lodash", ">=1.0.0-alpha.1");
    // The implementation ignores prerelease, so all these versions compare as 1.0.0
    // The range >=1.0.0-alpha.1 becomes >=1.0.0, so 1.0.0 satisfies it
    // checkPatchedVersionExists looks for versions that DON'T satisfy the vulnerable range
    // Since 1.0.0 satisfies >=1.0.0, there's no patched version, so it returns false
    expect(result).toBe(false);
  });

  it("counts prerelease versions as published versions", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify(["6.18.2", "7.0.0-beta.2", "7.0.0-beta.3"]),
      stderr: "",
    }));
    // babel-traverse shape: every published version, prereleases included,
    // sits below 7.23.2, so no patched version exists.
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "babel-traverse", "<7.23.2");
    expect(result).toBe(false);
  });

  it("returns false when the newest published version sits at the <= bound", async () => {
    const runner = vi.fn(async () => ({
      exitCode: 0,
      stdout: JSON.stringify(["6.5.4", "6.6.1"]),
      stderr: "",
    }));
    // elliptic shape: the newest version 6.6.1 is inside "<=6.6.1".
    const result = await checkPatchedVersionExists(runner, "/tmp/repo", "elliptic", "<=6.6.1");
    expect(result).toBe(false);
  });
});

// -- fillPatchedVersionExists -------------------------------------------------

describe("fillPatchedVersionExists", () => {
  /** A minimal audit detail: the fields the patched-version check reads. */
  function auditDetail(vulnerableRange: string, fixAvailable: AuditDetail["fixAvailable"] = false): AuditDetail {
    return {
      isDirect: false,
      via: [],
      fixAvailable,
      directParents: [],
      directParentsAreDev: false,
      severity: "high",
      vulnerableRange,
      patchedVersionExists: "unknown",
    };
  }

  it("checks a downgrade fix and a fixAvailable true, not only fixAvailable false", async () => {
    const calls: string[] = [];
    const runner = fakeRunner(
      {
        "npm view downgraded versions --json": { exitCode: 0, stdout: JSON.stringify(["1.0.0", "2.0.0"]), stderr: "" },
        "npm view true-fix versions --json": { exitCode: 0, stdout: JSON.stringify(["1.0.0", "2.0.0"]), stderr: "" },
      },
      calls,
    );
    const downgrade = auditDetail("<2.0.0", { name: "downgraded", version: "1.0.0", isSemVerMajor: false, isDowngrade: true });
    const trueFix = auditDetail("<2.0.0", true);
    await fillPatchedVersionExists([["downgraded", downgrade], ["true-fix", trueFix]], runner, "/tmp/repo");
    expect(downgrade.patchedVersionExists).toBe(true);
    expect(trueFix.patchedVersionExists).toBe(true);
    expect(calls).toEqual([
      "npm view downgraded versions --json",
      "npm view true-fix versions --json",
    ]);
  });

  it("runs npm view once per package even when several details need it", async () => {
    const calls: string[] = [];
    const runner = fakeRunner(
      { "npm view dup-pkg versions --json": { exitCode: 0, stdout: JSON.stringify(["1.0.0", "2.0.0"]), stderr: "" } },
      calls,
    );
    const first = auditDetail("<2.0.0");
    const second = auditDetail("<2.0.0");
    await fillPatchedVersionExists([["dup-pkg", first], ["dup-pkg", second]], runner, "/tmp/repo");
    expect(calls).toEqual(["npm view dup-pkg versions --json"]);
    expect(first.patchedVersionExists).toBe(true);
    expect(second.patchedVersionExists).toBe(true);
  });

  it("sets false without a registry call when the range is *", async () => {
    const calls: string[] = [];
    const runner = fakeRunner({}, calls);
    const wide = auditDetail("*", true);
    await fillPatchedVersionExists([["wide", wide]], runner, "/tmp/repo");
    expect(wide.patchedVersionExists).toBe(false);
    expect(calls).toEqual([]);
  });

  it("leaves the detail untouched when there is no vulnerable range", async () => {
    const calls: string[] = [];
    const runner = fakeRunner({}, calls);
    const noRange = auditDetail("");
    await fillPatchedVersionExists([["no-range", noRange]], runner, "/tmp/repo");
    expect(noRange.patchedVersionExists).toBe("unknown");
    expect(calls).toEqual([]);
  });

  it("keeps unknown when the registry call fails", async () => {
    const runner = vi.fn(async () => ({ exitCode: 1, stdout: "", stderr: "npm error" }));
    const offline = auditDetail("<2.0.0", true);
    await fillPatchedVersionExists([["offline", offline]], runner, "/tmp/repo");
    expect(offline.patchedVersionExists).toBe("unknown");
  });
});

// -- npm outdated ------------------------------------------------------------

describe("parseOutdated", () => {
  it("counts and names the outdated packages, sorted", () => {
    const result = parseOutdated(OUTDATED_JSON);
    expect(result.count).toBe(2);
    expect(result.names).toEqual(["form-data", "uuid"]);
  });

  it("treats empty output and {} as nothing outdated", () => {
    expect(parseOutdated("")).toEqual({ count: 0, names: [] });
    expect(parseOutdated("{}")).toEqual({ count: 0, names: [] });
  });

  it("treats unparseable output as nothing outdated", () => {
    expect(parseOutdated("npm error something")).toEqual({ count: 0, names: [] });
  });
});

// -- test output ---------------------------------------------------------------

describe("parseTestOutput", () => {
  it("reads vitest summaries", () => {
    expect(parseTestOutput("Test Files  1 failed (1)\n      Tests  2 failed | 10 passed (12)")).toEqual({
      failed: 2,
      passed: 10,
    });
    expect(parseTestOutput("      Tests  10 passed (10)")).toEqual({ passed: 10, failed: 0 });
  });

  it("reads jest summaries", () => {
    expect(parseTestOutput("Tests: 2 failed, 10 passed, 12 total")).toEqual({ failed: 2, passed: 10 });
    expect(parseTestOutput("Tests: 12 passed, 12 total")).toEqual({ failed: 0, passed: 12 });
  });

  it("reads TAP and mocha summaries", () => {
    expect(parseTestOutput("# pass 7\n# fail 1")).toEqual({ passed: 7, failed: 1 });
    expect(parseTestOutput("12 passing\n1 failing")).toEqual({ passed: 12, failed: 1 });
    expect(parseTestOutput("3 failures")).toEqual({ passed: 0, failed: 3 });
  });

  it("returns undefined when no summary is recognized", () => {
    expect(parseTestOutput("all output, no totals")).toBeUndefined();
  });
});

// -- runCommand (real subprocess, no network) ---------------------------------

describe("runCommand", () => {
  it("captures a non-zero exit as a result, not an error", async () => {
    const outcome = await runCommand("node", ["-e", "process.exit(3)"], tmpDir);
    expect(outcome.exitCode).toBe(3);
  });

  it("captures stdout and a zero exit", async () => {
    const outcome = await runCommand("node", ["-e", "process.stdout.write('hi')"], tmpDir);
    expect(outcome).toEqual({ exitCode: 0, stdout: "hi", stderr: "" });
  });

  it("reports a command that never ran as exitCode null", async () => {
    const outcome = await runCommand("definitely-not-a-real-binary-xyz", [], tmpDir);
    expect(outcome.exitCode).toBeNull();
    expect(outcome.stderr).toMatch(/ENOENT/);
  });

  it("never interprets shell metacharacters", async () => {
    const outcome = await runCommand(
      "node",
      ["-e", "process.stdout.write(process.argv.slice(1).join(' '))", "a;b", "`pwd`", "$HOME"],
      tmpDir,
    );
    expect(outcome.stdout).toBe("a;b `pwd` $HOME");
  });

  it("reports a command killed by a signal as exitCode null", async () => {
    const outcome = await runCommand("node", ["-e", "process.kill(process.pid, 'SIGTERM')"], tmpDir);
    expect(outcome.exitCode).toBeNull();
    expect(outcome.stderr).toContain("Command failed");
  });

  it("caps the output it keeps, like the old execFile maxBuffer", async () => {
    const outcome = await runCommand(
      "node",
      ["-e", "process.stdout.write('x'.repeat(33 * 1024 * 1024))"],
      tmpDir,
    );
    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout.length).toBe(32 * 1024 * 1024);
  });
});

// -- runCommand time limit (real subprocess, faked clock) ----------------------

describe("readCommandTimeoutMinutes", () => {
  it("defaults to 15 minutes when the variable is unset, empty or blank", () => {
    expect(DEFAULT_COMMAND_TIMEOUT_MINUTES).toBe(15);
    expect(readCommandTimeoutMinutes({})).toBe(DEFAULT_COMMAND_TIMEOUT_MINUTES);
    expect(readCommandTimeoutMinutes({ LAZARUS_COMMAND_TIMEOUT_MINUTES: "" })).toBe(DEFAULT_COMMAND_TIMEOUT_MINUTES);
    expect(readCommandTimeoutMinutes({ LAZARUS_COMMAND_TIMEOUT_MINUTES: "   " })).toBe(DEFAULT_COMMAND_TIMEOUT_MINUTES);
  });

  it("reads a positive integer", () => {
    expect(readCommandTimeoutMinutes({ LAZARUS_COMMAND_TIMEOUT_MINUTES: "1" })).toBe(1);
    expect(readCommandTimeoutMinutes({ LAZARUS_COMMAND_TIMEOUT_MINUTES: "30" })).toBe(30);
    expect(readCommandTimeoutMinutes({ LAZARUS_COMMAND_TIMEOUT_MINUTES: " 20 " })).toBe(20);
  });

  it("throws with a clear message on any value that is not a positive integer", () => {
    for (const raw of ["0", "-3", "2.5", "abc", "1e999", "1.0.0"]) {
      expect(() => readCommandTimeoutMinutes({ LAZARUS_COMMAND_TIMEOUT_MINUTES: raw })).toThrow(
        "LAZARUS_COMMAND_TIMEOUT_MINUTES must be a positive integer",
      );
    }
  });
});

describe("runCommand time limit", () => {
  it("leaves a command that finishes within the limit unchanged", async () => {
    const outcome = await runCommand("node", ["-e", "process.stdout.write('hi')"], tmpDir, {
      LAZARUS_COMMAND_TIMEOUT_MINUTES: "5",
    });
    expect(outcome).toEqual({ exitCode: 0, stdout: "hi", stderr: "" });
  });

  it("kills a command that runs past the limit and reports the output so far", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const readyFile = path.join(tmpDir, "ready-run.txt");
      const script =
        "process.stdout.write('partial\\n'); process.stderr.write('warn\\n'); " +
        `require('node:fs').writeFileSync('${readyFile}', '1'); setTimeout(() => {}, 600000)`;
      const promise = runCommand("node", ["-e", script], tmpDir, {
        LAZARUS_COMMAND_TIMEOUT_MINUTES: "1",
      });
      // Real milliseconds for the child to start and write: the faked clock
      // must not fire the limit before the command is running.
      expect(await waitForFile(readyFile)).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      const outcome = await promise;
      expect(outcome.exitCode).toBeNull();
      expect(outcome.timedOut).toBe(true);
      expect(outcome.stdout).toContain("partial");
      expect(outcome.stderr).toBe("warn\ntimed out after 1 minutes\n");
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it("SIGKILLs the group ten seconds later when the command ignores SIGTERM", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const readyFile = path.join(tmpDir, "ready-kill.txt");
      // The SIGTERM handler is registered before the ready file appears: when
      // the file exists, the command is up and already ignores SIGTERM.
      const script =
        "process.on('SIGTERM', () => {}); " +
        `require('node:fs').writeFileSync('${readyFile}', '1'); setTimeout(() => {}, 600000)`;
      const promise = runCommand("node", ["-e", script], tmpDir, {
        LAZARUS_COMMAND_TIMEOUT_MINUTES: "1",
      });
      expect(await waitForFile(readyFile)).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      let settled = false;
      void promise.then(() => {
        settled = true;
      });
      // Real milliseconds, not faked ones: let the ignored SIGTERM land and any
      // close event arrive. SIGTERM alone did not finish the command.
      await sleep(100);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(COMMAND_TIMEOUT_KILL_GRACE_MS);
      const outcome = await promise;
      expect(outcome.exitCode).toBeNull();
      expect(outcome.timedOut).toBe(true);
      expect(outcome.stderr).toContain("timed out after 1 minutes");
    } finally {
      vi.useRealTimers();
    }
  }, 15_000);

  it("kills the whole process group, so spawned children die too", async () => {
    const beatFile = path.join(tmpDir, "beat.txt");
    const childPidFile = path.join(tmpDir, "child-pid.txt");
    const grandchildScript =
      `require('node:fs').writeFileSync('${childPidFile}', String(process.pid)); ` +
      `let n = 0; setInterval(() => require('node:fs').writeFileSync('${beatFile}', String(++n)), 20);`;
    const parentScript =
      "const { spawn } = require('node:child_process');\n" +
      `spawn(process.execPath, ['-e', ${JSON.stringify(grandchildScript)}], { stdio: 'inherit' });\n` +
      "setInterval(() => {}, 1000);";
    const exists = async (file: string): Promise<boolean> => {
      try {
        await fs.stat(file);
        return true;
      } catch {
        return false;
      }
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const promise = runCommand("node", ["-e", parentScript], tmpDir, {
        LAZARUS_COMMAND_TIMEOUT_MINUTES: "1",
      });
      // Real milliseconds for the grandchild to start and beat; the faked clock
      // does not advance on its own, so the command's limit stays pending.
      for (let i = 0; i < 100; i++) {
        if ((await exists(beatFile)) && (await exists(childPidFile))) {
          break;
        }
        await sleep(20);
      }
      expect(await exists(childPidFile)).toBe(true);
      expect(await exists(beatFile)).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      const outcome = await promise;
      expect(outcome.timedOut).toBe(true);
      // The grandchild's heartbeat stopped: the group kill reached processes
      // that are not direct children of the night.
      const beatAtKill = await fs.readFile(beatFile, "utf8");
      await sleep(100);
      expect(await fs.readFile(beatFile, "utf8")).toBe(beatAtKill);
    } finally {
      vi.useRealTimers();
      // Never leave the grandchild behind, even if an assertion failed first.
      try {
        const pid = Number(await fs.readFile(childPidFile, "utf8"));
        if (Number.isInteger(pid) && pid > 0) {
          process.kill(pid, "SIGKILL");
        }
      } catch {
        // The grandchild never started or is already gone.
      }
    }
  }, 20_000);
});

// -- SonarQube Cloud ----------------------------------------------------------

describe("fetchSonarMetrics", () => {
  it("reads the measures from the SonarQube Cloud web API", async () => {
    const { impl, calls } = fakeFetch(SONAR_MEASURES);
    const result = await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: impl, baseUrl: "https://sonar.test/" });

    expect(result).toEqual({
      status: "ok",
      metrics: { bugs: 3, vulnerabilities: 1, codeSmells: 104, securityHotspots: 2, coverage: 12.5 },
      issues: [],
    });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin).toBe("https://sonar.test");
    expect(url.pathname).toBe("/api/measures/component");
    expect(url.searchParams.get("component")).toBe("test-org_request");
    expect(url.searchParams.get("organization")).toBe("test-org");
    expect(url.searchParams.get("metricKeys")).toBe("bugs,vulnerabilities,code_smells,security_hotspots,coverage");
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("records missing SonarQube configuration as a missing value, not a failure", async () => {
    const { impl } = fakeFetch(SONAR_MEASURES);

    const all = await fetchSonarMetrics({}, { fetchImpl: impl });
    expect(all).toEqual({ status: "missing_config", missing: ["SONAR_TOKEN", "SONAR_ORGANIZATION", "SONAR_PROJECT_KEY_PATIENT"] });

    const partial = await fetchSonarMetrics(
      { SONAR_TOKEN: "t", SONAR_ORGANIZATION: "o" },
      { fetchImpl: impl },
    );
    expect(partial).toEqual({ status: "missing_config", missing: ["SONAR_PROJECT_KEY_PATIENT"] });
    expect(impl).not.toHaveBeenCalled();
  });

  it("records an HTTP error and a network failure as errors", async () => {
    const failing = fakeFetch("nope", 404);
    expect(await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: failing.impl })).toEqual({
      status: "error",
      error: "SonarQube measures request failed with HTTP 404",
    });

    const throwing = vi.fn(async () => {
      throw new Error("connection refused");
    });
    expect(await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: throwing })).toEqual({
      status: "error",
      error: "connection refused",
    });
  });

  it("records a response without measures and blank values honestly", async () => {
    const noMeasures = fakeFetch({ errors: [{ msg: "not found" }] });
    expect(await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: noMeasures.impl })).toEqual({
      status: "error",
      error: "SonarQube response had no component.measures array",
    });

    const blankCoverage = fakeFetch({
      component: { measures: [{ metric: "bugs", value: "0" }, { metric: "coverage" }] },
    });
    expect(await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: blankCoverage.impl })).toEqual({
      status: "ok",
      metrics: { bugs: 0, vulnerabilities: null, codeSmells: null, securityHotspots: null, coverage: null },
      issues: [],
    });
  });

  it("handles non-JSON response", async () => {
    const notJson = vi.fn(async () => {
      const res = new Response("not json", { status: 200, headers: { "Content-Type": "text/plain" } });
      return res;
    });
    const result = await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: notJson });
    expect(result.status).toBe("error");
    expect(result.error).toContain("SonarQube response was not JSON");
  });

  it("handles non-array measures", async () => {
    const badMeasures = fakeFetch({ component: { measures: "not an array" } });
    expect(await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: badMeasures.impl })).toEqual({
      status: "error",
      error: "SonarQube response had no component.measures array",
    });
  });

  it("skips non-object entries in measures", async () => {
    const badEntries = fakeFetch({
      component: { measures: ["string", 123, null, { metric: "bugs", value: "5" }] },
    });
    const result = await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: badEntries.impl });
    expect(result).toEqual({
      status: "ok",
      metrics: { bugs: 5, vulnerabilities: null, codeSmells: null, securityHotspots: null, coverage: null },
      issues: [],
    });
  });

  it("skips entries with missing or invalid metric/value", async () => {
    const badEntries = fakeFetch({
      component: {
        measures: [
          { metric: "bugs" }, // no value
          { value: "10" }, // no metric
          { metric: "bugs", value: "" }, // empty value
          { metric: "bugs", value: "   " }, // whitespace value
          { metric: "unknown_metric", value: "42" }, // unknown metric
          { metric: "bugs", value: "not-a-number" }, // NaN
          { metric: "bugs", value: "Infinity" }, // Infinity
          { metric: "bugs", value: "3" }, // valid
        ],
      },
    });
    const result = await fetchSonarMetrics(NIGHT_ENV, { fetchImpl: badEntries.impl });
    expect(result).toEqual({
      status: "ok",
      metrics: { bugs: 3, vulnerabilities: null, codeSmells: null, securityHotspots: null, coverage: null },
      issues: [],
    });
  });
});

// -- SonarQube issues -----------------------------------------------------------

const SONAR_ISSUES_RESPONSE = {
  issues: [
    {
      key: "ISSUE-1",
      rule: "typescript:S1234",
      severity: "MAJOR",
      component: "test-org_request:src/foo.ts",
      line: 10,
      message: "Function has too many lines",
      type: "CODE_SMELL",
    },
    {
      key: "ISSUE-2",
      rule: "typescript:S5678",
      severity: "CRITICAL",
      component: "test-org_request:src/foo.ts",
      line: 25,
      message: "Remove this unused variable",
      type: "CODE_SMELL",
    },
    {
      key: "ISSUE-3",
      rule: "typescript:S9999",
      severity: "BLOCKER",
      component: "test-org_request:src/bar.ts",
      line: 5,
      message: "Potential null pointer dereference",
      type: "BUG",
    },
    {
      key: "ISSUE-4",
      rule: "typescript:S1111",
      severity: "MAJOR",
      component: "test-org_request:src/baz.ts",
      line: null,
      message: "Vulnerable dependency",
      type: "VULNERABILITY",
    },
    // Issue with different project key prefix (should not be stripped)
    {
      key: "ISSUE-5",
      rule: "typescript:S2222",
      severity: "MINOR",
      component: "other-project:src/other.ts",
      line: 1,
      message: "Other project issue",
      type: "CODE_SMELL",
    },
    // Issue with missing line
    {
      key: "ISSUE-6",
      rule: "typescript:S3333",
      severity: "INFO",
      component: "test-org_request:src/qux.ts",
      message: "Missing line issue",
      type: "BUG",
    },
  ],
};

describe("fetchSonarIssues", () => {
  it("fetches and parses issues, stripping project key prefix", async () => {
    const { impl, calls } = fakeFetch(SONAR_ISSUES_RESPONSE);
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: impl, baseUrl: "https://sonar.test/" }, logger);

    expect(issues).toHaveLength(6); // All 6 issues included: 4 with prefix stripped, 1 with different prefix kept, 1 with missing line
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin).toBe("https://sonar.test");
    expect(url.pathname).toBe("/api/issues/search");
    expect(url.searchParams.get("componentKeys")).toBe("test-org_request");
    expect(url.searchParams.get("resolved")).toBe("false");
    expect(url.searchParams.get("types")).toBe("CODE_SMELL,BUG,VULNERABILITY");
    expect(url.searchParams.get("ps")).toBe("100");
    expect(url.searchParams.get("organization")).toBe("test-org");
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer test-token");

    // First issue: CODE_SMELL in src/foo.ts line 10
    expect(issues[0]).toEqual({
      type: "CODE_SMELL",
      rule: "typescript:S1234",
      severity: "MAJOR",
      filePath: "src/foo.ts",
      line: 10,
      message: "Function has too many lines",
    });
    // Second issue: CODE_SMELL in src/foo.ts line 25
    expect(issues[1]).toEqual({
      type: "CODE_SMELL",
      rule: "typescript:S5678",
      severity: "CRITICAL",
      filePath: "src/foo.ts",
      line: 25,
      message: "Remove this unused variable",
    });
    // Third issue: BUG in src/bar.ts line 5
    expect(issues[2]).toEqual({
      type: "BUG",
      rule: "typescript:S9999",
      severity: "BLOCKER",
      filePath: "src/bar.ts",
      line: 5,
      message: "Potential null pointer dereference",
    });
    // Fourth issue: VULNERABILITY in src/baz.ts, no line
    expect(issues[3]).toEqual({
      type: "VULNERABILITY",
      rule: "typescript:S1111",
      severity: "MAJOR",
      filePath: "src/baz.ts",
      line: null,
      message: "Vulnerable dependency",
    });
    // Fifth issue: CODE_SMELL in other-project:src/other.ts (prefix not stripped)
    expect(issues[4]).toEqual({
      type: "CODE_SMELL",
      rule: "typescript:S2222",
      severity: "MINOR",
      filePath: "other-project:src/other.ts",
      line: 1,
      message: "Other project issue",
    });
    // Sixth issue: BUG in src/qux.ts, no line field at all
    expect(issues[5]).toEqual({
      type: "BUG",
      rule: "typescript:S3333",
      severity: "INFO",
      filePath: "src/qux.ts",
      line: null,
      message: "Missing line issue",
    });
  });

  it("returns empty list and logs event when config is missing", async () => {
    const { impl } = fakeFetch(SONAR_ISSUES_RESPONSE);
    const logger = openLogger();
    const issues = await fetchSonarIssues({}, { fetchImpl: impl }, logger);
    expect(issues).toEqual([]);
    expect(impl).not.toHaveBeenCalled();
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const failedEvent = events.find((e) => e.event === "triage.sonar_issues_failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent.detail.reason).toContain("missing config");
  });

  it("returns empty list and logs event on HTTP error", async () => {
    const failing = fakeFetch("not found", 404);
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: failing.impl }, logger);
    expect(issues).toEqual([]);
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const failedEvent = events.find((e) => e.event === "triage.sonar_issues_failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent.detail.reason).toBe("HTTP 404");
  });

  it("returns empty list and logs event on network failure", async () => {
    const throwing = vi.fn(async () => {
      throw new Error("connection refused");
    });
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: throwing }, logger);
    expect(issues).toEqual([]);
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const failedEvent = events.find((e) => e.event === "triage.sonar_issues_failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent.detail.reason).toBe("connection refused");
  });

  it("returns empty list and logs event on malformed JSON", async () => {
    const badJson = fakeFetch("not json");
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: badJson.impl }, logger);
    expect(issues).toEqual([]);
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const failedEvent = events.find((e) => e.event === "triage.sonar_issues_failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent.detail.reason).toContain("not JSON");
  });

  it("returns empty list and logs event when issues array is missing", async () => {
    const noIssues = fakeFetch({ errors: [{ msg: "not found" }] });
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: noIssues.impl }, logger);
    expect(issues).toEqual([]);
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const failedEvent = events.find((e) => e.event === "triage.sonar_issues_failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent.detail.reason).toBe("no issues array");
  });

  it("caps results at 100 issues", async () => {
    const manyIssues = { issues: Array.from({ length: 150 }, (_, i) => ({
      key: `ISSUE-${i}`,
      rule: `rule:${i}`,
      severity: "MAJOR",
      component: `test-org_request:src/file${i}.ts`,
      line: i,
      message: `Message ${i}`,
      type: "CODE_SMELL",
    })) };
    const { impl } = fakeFetch(manyIssues);
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: impl }, logger);
    expect(issues).toHaveLength(100);
  });

  it("filters out unknown issue types", async () => {
    const mixed = {
      issues: [
        { key: "1", rule: "r1", severity: "MAJOR", component: "test-org_request:a.ts", line: 1, message: "m1", type: "CODE_SMELL" },
        { key: "2", rule: "r2", severity: "MAJOR", component: "test-org_request:b.ts", line: 2, message: "m2", type: "UNKNOWN_TYPE" },
        { key: "3", rule: "r3", severity: "MAJOR", component: "test-org_request:c.ts", line: 3, message: "m3", type: "BUG" },
      ],
    };
    const { impl } = fakeFetch(mixed);
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: impl }, logger);
    expect(issues).toHaveLength(2);
    expect(issues.map((i) => i.type)).toEqual(["CODE_SMELL", "BUG"]);
  });

  it("skips malformed issue entries", async () => {
    const mixed = {
      issues: [
        { key: "1", rule: "r1", severity: "MAJOR", component: "test-org_request:a.ts", line: 1, message: "m1", type: "CODE_SMELL" },
        "not an object",
        { key: "2", rule: "r2" }, // missing fields
        { key: "3", rule: "r3", severity: "MAJOR", component: "test-org_request:c.ts", line: 3, message: "m3", type: "BUG" },
      ],
    };
    const { impl } = fakeFetch(mixed);
    const logger = openLogger();
    const issues = await fetchSonarIssues(NIGHT_ENV, { fetchImpl: impl }, logger);
    expect(issues).toHaveLength(2);
  });

  it("logs failure event before resolving on network error", async () => {
    let resolveFetch: (value: Response) => void;
    const fetchPromise = new Promise<Response>((resolve) => {
      resolveFetch = resolve;
    });
    const throwingFetch = vi.fn(async () => fetchPromise);
    const logger = openLogger();
    const issuesPromise = fetchSonarIssues(NIGHT_ENV, { fetchImpl: throwingFetch }, logger);
    
    // Resolve the fetch with an error response
    resolveFetch!(new Response(null, { status: 500, statusText: "Internal Server Error" }));
    const issues = await issuesPromise;
    
    expect(issues).toEqual([]);
    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line));
    const failedEvent = events.find((e) => e.event === "triage.sonar_issues_failed");
    expect(failedEvent).toBeDefined();
    expect(failedEvent.detail.reason).toBe("HTTP 500");
  });
});

// -- build script choice -------------------------------------------------------

describe("chooseBuildScript", () => {
  it("prefers npm run build", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    expect(await chooseBuildScript(repoPath)).toEqual({ name: "build" });
  });

  it("skips the build when there is no build script", async () => {
    const repoPath = await writePatient({ pretest: "x", prepare: "y", test: "z" });
    expect(await chooseBuildScript(repoPath)).toEqual({ name: null, note: "no build script; build skipped" });
  });

  it("records why no build could run", async () => {
    const noPkg = await writePatient(null);
    expect((await chooseBuildScript(noPkg)).note).toMatch(/no readable package\.json/);

    const badJson = path.join(tmpDir, "badjson");
    await fs.mkdir(badJson);
    await fs.writeFile(path.join(badJson, "package.json"), "{oops", "utf8");
    expect((await chooseBuildScript(badJson)).note).toMatch(/not valid JSON/);

    const noScripts = await writePatient(null);
    await fs.writeFile(path.join(noScripts, "package.json"), JSON.stringify({ name: "patient" }), "utf8");
    expect((await chooseBuildScript(noScripts)).note).toMatch(/no scripts/);

    const emptyScripts = await writePatient({});
    expect((await chooseBuildScript(emptyScripts)).note).toMatch(/no build script/);
  });
});

// -- buildVitals ---------------------------------------------------------------

describe("buildVitals", () => {
  it("runs every step, logs events and checkpoints them, and records the vitals", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    const calls: string[] = [];
    const runner = fakeRunner(PLAIN_RESPONSES, calls);
    const { impl: fetchImpl, calls: fetchCalls } = fakeFetch(SONAR_MEASURES);
    const logger = openLogger();
    const checkpoints = await openCheckpoints();

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      logger,
      checkpoints,
      runner,
      sonar: { fetchImpl, baseUrl: "https://sonar.test" },
      now: FIXED_NOW,
    });

    expect(vitals.patient).toEqual({
      repoUrl: NIGHT_ENV.TARGET_REPO_URL,
      branch: NIGHT_ENV.TARGET_BRANCH,
      repoPath,
    });
    // no lockfile in the checkout: npm install, not npm ci
    expect(vitals.install).toEqual({ command: "npm install", exitCode: 0, ok: true });
    expect(vitals.build).toMatchObject({ command: "npm run build", exitCode: 0, ok: true, outputTail: "built" });
    expect(vitals.tests).toEqual({ command: "npm test -- --coverage", exitCode: 0, passed: 3, failed: 0, parsed: true, durationSeconds: 0, failedNames: [], failedGroups: [] });
    expect(vitals.audit.counts).toEqual({ info: 0, low: 1, moderate: 2, high: 1, critical: 1 });
    expect(vitals.audit.packages).toEqual(["form-data", "tough-cookie"]);
    expect(vitals.outdated).toEqual({ count: 2, names: ["form-data", "uuid"] });
    expect(vitals.sonar).toEqual({
      status: "ok",
      metrics: { bugs: 3, vulnerabilities: 1, codeSmells: 104, securityHotspots: 2, coverage: 12.5 },
      issues: [],
    });
    expect(vitals.recordedAt).toBe("2026-12-19T21:04:11.532Z");
    expect(calls).toEqual([
      "npm install",
      "npm run build",
      "npm test -- --coverage",
      "npm audit --json",
      "npm outdated --json",
    ]);
    expect(fetchCalls).toHaveLength(2); // metrics + issues

    const records = await checkpoints.load();
    expect(records.map((r) => `${r.jobId}:${r.step}:${r.status}`)).toEqual(
      TRIAGE_STEPS.map((step) => `triage:${step}:done`),
    );

    await logger.flush();
    const jsonl = await fs.readFile(path.join(tmpDir, "runs", `${logger.runStamp}.jsonl`), "utf8");
    const events = jsonl.trim().split("\n").map((line) => JSON.parse(line) as { event: string });
    expect(events.at(-1)?.event).toBe("triage.vitals");
    for (const step of TRIAGE_STEPS) {
      expect(events.filter((e) => e.event === "triage.step.started" && (e as { detail?: { step?: string } }).detail?.step === step)).toHaveLength(1);
      expect(events.filter((e) => e.event === "triage.step.finished" && (e as { detail?: { step?: string } }).detail?.step === step)).toHaveLength(1);
    }
  });

  it("uses npm ci when the checkout has a lockfile", async () => {
    const repoPath = await writePatient({ build: "true" }, true);
    const calls: string[] = [];
    const runner = fakeRunner(PLAIN_RESPONSES, calls);

    const vitals = await buildVitals({
      repoPath,
      config: { targetRepoUrl: "https://github.com/Swastikkkkk/request.git", targetBranch: "master" },
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      env: NIGHT_ENV,
    });

    expect(vitals.install.command).toBe("npm ci");
    expect(calls[0]).toBe("npm ci");
  });

  it("resumes without redoing finished steps: results come from the checkpoints", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    const checkpoints = await openCheckpoints();
    const { impl: fetchImpl, calls: fetchCalls } = fakeFetch(SONAR_MEASURES);

    const first = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      checkpoints,
      runner: fakeRunner(PLAIN_RESPONSES),
      sonar: { fetchImpl, baseUrl: "https://sonar.test" },
      now: FIXED_NOW,
    });

    // A fresh store instance over the same file, like a restarted night.
    const resumed = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      checkpoints: await openCheckpoints(),
      runner: fakeRunner({}), // every call would fail: nothing may be redone
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl, baseUrl: "https://sonar.test" },
      now: FIXED_NOW,
    });

    expect(resumed.install).toEqual(first.install);
    expect(resumed.build).toEqual(first.build);
    expect(resumed.tests).toEqual(first.tests);
    expect(resumed.audit).toEqual(first.audit);
    expect(resumed.outdated).toEqual(first.outdated);
    expect(resumed.sonar).toEqual(first.sonar);
    expect(fetchCalls).toHaveLength(2); // metrics + issues
  });

  it("resumes at the next unfinished step after a crash in the middle", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    const checkpoints = await openCheckpoints();
    await checkpoints.markStep("triage", "install", "done", undefined, {
      command: "npm ci",
      exitCode: 0,
      ok: true,
    });
    await checkpoints.markStep("triage", "build", "done", undefined, {
      command: "npm run build",
      exitCode: 0,
      ok: true,
      outputTail: "built earlier",
    });
    const calls: string[] = [];
    const runner = fakeRunner(PLAIN_RESPONSES, calls);

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      checkpoints,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });

    expect(calls).toEqual(["npm test -- --coverage", "npm audit --json", "npm outdated --json"]);
    expect(vitals.install.command).toBe("npm ci");
    expect(vitals.build.outputTail).toBe("built earlier");
  });

  it("marks a step failed when its work throws, and reruns it on the next night", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    const logger = openLogger();
    const checkpoints = await openCheckpoints();
    const responses: Record<string, CommandOutcome> = { ...PLAIN_RESPONSES };
    // The tests step explodes: an unexpected error, not just a non-zero exit.
    const runner: CommandRunner = async (file, args) => {
      const key = [file, ...args].join(" ");
      if (key === "npm test -- --coverage") {
        throw new Error("test runner exploded");
      }
      const outcome = responses[key];
      if (outcome === undefined) {
        throw new Error(`unexpected command: ${key}`);
      }
      return outcome;
    };

    await expect(
      buildVitals({
        repoPath,
        env: NIGHT_ENV,
        logger,
        checkpoints,
        runner,
        sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      }),
    ).rejects.toThrow("test runner exploded");

    const failed = (await checkpoints.load()).find((r) => r.step === "tests");
    expect(failed).toMatchObject({ jobId: "triage", status: "failed" });

    // The next night reruns the failed step (and nothing before it).
    const calls: string[] = [];
    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      logger,
      checkpoints,
      runner: fakeRunner(PLAIN_RESPONSES, calls),
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      now: FIXED_NOW,
    });
    expect(calls).toEqual(["npm test -- --coverage", "npm audit --json", "npm outdated --json"]);
    expect(vitals.tests).toEqual({ command: "npm test -- --coverage", exitCode: 0, passed: 3, failed: 0, parsed: true, durationSeconds: 0, failedNames: [], failedGroups: [] });
  });

  it("records an unparseable test output via the exit status", async () => {
    const repoPath = await writePatient({ build: "true" });
    const runner = fakeRunner({
      "npm install": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "", stderr: "" },
      "npm test -- --coverage": { exitCode: 1, stdout: "no totals here", stderr: "" },
      "npm audit --json": { exitCode: 0, stdout: "", stderr: "" },
      "npm outdated --json": { exitCode: 0, stdout: "", stderr: "" },
    });

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      now: FIXED_NOW,
    });
    expect(vitals.tests).toEqual({ command: "npm test -- --coverage", exitCode: 1, passed: null, failed: 1, parsed: false, durationSeconds: 0, failedNames: [], failedGroups: [] });
  });

  it("measures the wall time of the test command with the injected clock, rounded up", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    let ms = Date.parse("2026-12-19T21:04:11.532Z");
    const now = (): Date => new Date(ms);
    const inner = fakeRunner(PLAIN_RESPONSES);
    // The clock only moves while the test command runs: 4.5 seconds of wall
    // time, which rounds up to 5 whole seconds. The other commands see no time
    // pass, so only the test command carries a duration.
    const runner: CommandRunner = async (file, args, cwd) => {
      const outcome = await inner(file, args, cwd);
      if ([file, ...args].join(" ") === "npm test -- --coverage") {
        ms += 4_500;
      }
      return outcome;
    };

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      now,
    });

    expect(vitals.tests.durationSeconds).toBe(5);
  });

  it("runs LAZARUS_PATIENT_TEST_COMMAND instead of the default", async () => {
    const repoPath = await writePatient({ build: "true" });
    const calls: string[] = [];
    const runner = fakeRunner(
      { ...PLAIN_RESPONSES, "npm run test-cov": { exitCode: 0, stdout: "Tests  4 passed (4)\n", stderr: "" } },
      calls,
    );

    const vitals = await buildVitals({
      repoPath,
      env: { ...NIGHT_ENV, LAZARUS_PATIENT_TEST_COMMAND: "npm run test-cov" },
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      now: FIXED_NOW,
    });
    expect(vitals.tests).toEqual({ command: "npm run test-cov", exitCode: 0, passed: 4, failed: 0, parsed: true, durationSeconds: 0, failedNames: [], failedGroups: [] });
    expect(calls).toContain("npm run test-cov");
  });

  it("runs LAZARUS_PATIENT_INSTALL_COMMAND instead of the npm ci/install default", async () => {
    const repoPath = await writePatient({ build: "true" });
    const calls: string[] = [];
    const runner = fakeRunner(
      { ...PLAIN_RESPONSES, "npm install --legacy-peer-deps --no-audit --no-fund": { exitCode: 0, stdout: "", stderr: "" } },
      calls,
    );

    const vitals = await buildVitals({
      repoPath,
      env: { ...NIGHT_ENV, LAZARUS_PATIENT_INSTALL_COMMAND: "npm install --legacy-peer-deps --no-audit --no-fund" },
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });
    expect(vitals.install).toEqual({
      command: "npm install --legacy-peer-deps --no-audit --no-fund",
      exitCode: 0,
      ok: true,
    });
    expect(calls[0]).toBe("npm install --legacy-peer-deps --no-audit --no-fund");
  });

  it("records the failing test count at the base", async () => {
    const repoPath = await writePatient({ build: "true" });
    const runner = fakeRunner({
      ...PLAIN_RESPONSES,
      "npm test -- --coverage": { exitCode: 1, stdout: "Tests  2 failed | 3 passed (5)\n", stderr: "" },
    });

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
      now: FIXED_NOW,
    });
    expect(vitals.tests).toEqual({ command: "npm test -- --coverage", exitCode: 1, passed: 3, failed: 2, parsed: true, durationSeconds: 0, failedNames: [], failedGroups: [] });
  });

  it("groups the failing tests by file in the vitals", async () => {
    const repoPath = await writePatient({ build: "true" });
    const tap = [
      "not ok 1 should be equal",
      "  ---",
      "    actual:   400",
      `    at: Request._callback (${repoPath}/tests/test-form-data.js:114:9)`,
      "  ...",
    ].join("\n");
    const runner = fakeRunner({
      ...PLAIN_RESPONSES,
      "npm test -- --coverage": { exitCode: 1, stdout: `Tests  1 failed | 3 passed (4)\n${tap}\n`, stderr: "" },
    });

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });
    expect(vitals.tests.failedGroups).toEqual([
      { file: "tests/test-form-data.js", names: ["should be equal"], errors: ["400"] },
    ]);
  });

  it("skips build when there is no build script", async () => {
    const repoPath = await writePatient({ test: "true" });
    await fs.writeFile(path.join(repoPath, "package-lock.json"), "{}", "utf8");

    const calls: string[] = [];
    const runner = fakeRunner({
      "npm ci": { exitCode: 0, stdout: "", stderr: "" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  3 passed (3)\n", stderr: "" },
      "npm audit --json": { exitCode: 0, stdout: "{}", stderr: "" },
      "npm outdated --json": { exitCode: 1, stdout: "{}", stderr: "" },
    }, calls);
    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });
    expect(vitals.build).toEqual({ command: null, exitCode: null, ok: true, note: "no build script; build skipped" });
    // npm run build should not be called
    expect(calls).not.toContain("npm run build");
  });

  it("handles missing package.json gracefully in audit step", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    await fs.writeFile(path.join(repoPath, "package-lock.json"), "{}", "utf8");
    // Remove package.json
    await fs.rm(path.join(repoPath, "package.json"), { force: true });

    const runner = fakeRunner({
      "npm ci": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  3 passed (3)\n", stderr: "" },
      "npm audit --json": { exitCode: 0, stdout: AUDIT_V2_WITH_METADATA, stderr: "" },
      "npm outdated --json": { exitCode: 1, stdout: "{}", stderr: "" },
    });
    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });
    expect(vitals.audit).toBeDefined();
    // Should not crash, markAuditDowngrades handles missing package.json
  });

  it("records directParentsAreDev based on devDependencies", async () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "taper": {
          severity: "high",
          isDirect: true,
          range: "*",
          effects: [],
          via: [{ source: 1, title: "Test", severity: "high" }, "tap"],
          fixAvailable: false,
        },
        "tap": {
          severity: "high",
          isDirect: false,
          range: "0.1.1 - 1.0.7",
          effects: ["taper"],
          via: [{ source: 2, title: "Test", severity: "high" }, "runforcover"],
          fixAvailable: false,
        },
        "runforcover": {
          severity: "high",
          isDirect: false,
          range: "*",
          effects: ["tap"],
          via: [{ source: 3, title: "Test", severity: "high" }, "bunker"],
          fixAvailable: false,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 3, critical: 0, total: 3 } },
    });
    const repoPath = await writePatient({ build: "true", test: "true" });
    // Write package.json with taper in devDependencies
    await fs.writeFile(path.join(repoPath, "package.json"), JSON.stringify({
      name: "patient",
      scripts: { build: "true", test: "true" },
      devDependencies: { taper: "*" },
    }), "utf8");
    await fs.writeFile(path.join(repoPath, "package-lock.json"), "{}", "utf8");

    const runner = fakeRunner({
      "npm ci": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  3 passed (3)\n", stderr: "" },
      "npm audit --json": { exitCode: 0, stdout: auditJson, stderr: "" },
      "npm outdated --json": { exitCode: 1, stdout: "{}", stderr: "" },
    });
    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });
    // taper is direct, its own parent - should be dev
    expect(vitals.audit.details?.['taper'].directParentsAreDev).toBe(true);
    // tap's direct parent is taper (devDependency)
    expect(vitals.audit.details?.['tap'].directParentsAreDev).toBe(true);
    // runforcover's direct parent is taper (devDependency)
    expect(vitals.audit.details?.['runforcover'].directParentsAreDev).toBe(true);
  });

  it("sets patchedVersionExists to false when vulnerableRange is *", async () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        "test-pkg": {
          severity: "high",
          isDirect: false,
          range: "*",
          effects: ["parent"],
          via: [{ source: 1, title: "Test", severity: "high" }],
          fixAvailable: false,
        },
        "parent": {
          severity: "high",
          isDirect: true,
          range: "*",
          effects: [],
          via: [{ source: 2, title: "Test", severity: "high" }, "test-pkg"],
          fixAvailable: false,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 2, critical: 0, total: 2 } },
    });
    const repoPath = await writePatient({ build: "true", test: "true" });
    await fs.writeFile(path.join(repoPath, "package.json"), JSON.stringify({
      name: "patient",
      scripts: { build: "true", test: "true" },
      dependencies: { parent: "*" },
    }), "utf8");
    await fs.writeFile(path.join(repoPath, "package-lock.json"), "{}", "utf8");

    const calls: string[] = [];
    const runner = fakeRunner({
      "npm ci": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  3 passed (3)\n", stderr: "" },
      "npm audit --json": { exitCode: 0, stdout: auditJson, stderr: "" },
      "npm outdated --json": { exitCode: 1, stdout: "{}", stderr: "" },
    }, calls);
    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });
    // vulnerableRange is "*", so patchedVersionExists should be false without registry lookup
    expect(vitals.audit.details?.['test-pkg'].patchedVersionExists).toBe(false);
    expect(vitals.audit.details?.['parent'].patchedVersionExists).toBe(false);
    // "*" makes no registry call, whatever fixAvailable says
    expect(calls.filter((call) => call.startsWith("npm view "))).toEqual([]);
  });

  it("checks the patched version for every advisory package, whatever fixAvailable says", async () => {
    const auditJson = JSON.stringify({
      vulnerabilities: {
        // A downgrade fix: npm audit offers an older major than the patient
        // declares. The check must still run for it (babel-traverse shape).
        "babel-traverse": {
          severity: "moderate",
          isDirect: true,
          via: [{ source: 1, title: "Babel traverse ReDoS", severity: "moderate", range: "<7.23.2" }],
          fixAvailable: { name: "babel-traverse", version: "6.26.0", isSemVerMajor: true },
        },
        // fixAvailable true: the check must still run (elliptic shape).
        "elliptic": {
          severity: "critical",
          isDirect: false,
          nodes: ["browserify", "elliptic"],
          via: [{ source: 2, title: "ECDSA signature malleability", severity: "critical", range: "<=6.6.1" }, "browserify"],
          fixAvailable: true,
        },
        // Every published version sits inside the range: false.
        "stale-pkg": {
          severity: "high",
          isDirect: true,
          via: [{ source: 3, title: "Old advisory", severity: "high", range: "<2.0.0" }],
          fixAvailable: { name: "stale-pkg", version: "1.9.0", isSemVerMajor: false },
        },
        // A newer published version sits outside the range: true.
        "fresh-pkg": {
          severity: "high",
          isDirect: true,
          via: [{ source: 4, title: "New advisory", severity: "high", range: "<2.0.0" }],
          fixAvailable: false,
        },
        // The registry call fails: unknown, like every failed lookup.
        "offline-pkg": {
          severity: "low",
          isDirect: true,
          via: [{ source: 5, title: "Offline advisory", severity: "low", range: "<1.0.0" }],
          fixAvailable: true,
        },
        // No range in the advisory: "*" stays false with no registry call.
        "wide-pkg": {
          severity: "low",
          isDirect: true,
          via: [{ source: 6, title: "Everything advisory", severity: "low" }],
          fixAvailable: true,
        },
      },
      metadata: { vulnerabilities: { info: 0, low: 2, moderate: 1, high: 2, critical: 1, total: 6 } },
    });
    const repoPath = await writePatient({ build: "true", test: "true" });
    // babel-traverse is declared with major 7 while the fix offers 6: a downgrade.
    await fs.writeFile(path.join(repoPath, "package.json"), JSON.stringify({
      name: "patient",
      scripts: { build: "true", test: "true" },
      dependencies: { "babel-traverse": "^7.0.0" },
    }), "utf8");
    await fs.writeFile(path.join(repoPath, "package-lock.json"), "{}", "utf8");

    const calls: string[] = [];
    const runner = fakeRunner({
      "npm ci": { exitCode: 0, stdout: "", stderr: "" },
      "npm run build": { exitCode: 0, stdout: "built\n", stderr: "" },
      "npm test -- --coverage": { exitCode: 0, stdout: "Tests  3 passed (3)\n", stderr: "" },
      "npm audit --json": { exitCode: 0, stdout: auditJson, stderr: "" },
      "npm outdated --json": { exitCode: 1, stdout: "{}", stderr: "" },
      // babel-traverse: every published version, the 7.0.0-beta prereleases
      // included, sits below 7.23.2.
      "npm view babel-traverse versions --json": { exitCode: 0, stdout: JSON.stringify(["6.18.2", "7.0.0-beta.2", "7.0.0-beta.3"]), stderr: "" },
      // elliptic: the newest published version is 6.6.1, inside "<=6.6.1".
      "npm view elliptic versions --json": { exitCode: 0, stdout: JSON.stringify(["6.5.4", "6.6.1"]), stderr: "" },
      "npm view stale-pkg versions --json": { exitCode: 0, stdout: JSON.stringify(["1.0.0", "1.5.0", "1.9.0"]), stderr: "" },
      "npm view fresh-pkg versions --json": { exitCode: 0, stdout: JSON.stringify(["1.0.0", "2.0.0"]), stderr: "" },
      "npm view offline-pkg versions --json": { exitCode: 1, stdout: "", stderr: "npm error code E404" },
    }, calls);

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });

    // The downgrade fix and the fixAvailable true are both checked.
    expect(vitals.audit.details?.['babel-traverse'].fixAvailable).toMatchObject({ isDowngrade: true });
    expect(vitals.audit.details?.['babel-traverse'].patchedVersionExists).toBe(false);
    expect(vitals.audit.details?.['elliptic'].patchedVersionExists).toBe(false);
    // All published versions inside the range: false; one outside: true.
    expect(vitals.audit.details?.['stale-pkg'].patchedVersionExists).toBe(false);
    expect(vitals.audit.details?.['fresh-pkg'].patchedVersionExists).toBe(true);
    // A failing npm view keeps unknown; "*" makes no call at all.
    expect(vitals.audit.details?.['offline-pkg'].patchedVersionExists).toBe("unknown");
    expect(vitals.audit.details?.['wide-pkg'].patchedVersionExists).toBe(false);
    // One npm view per package, none for the "*" range.
    expect(calls.filter((call) => call.startsWith("npm view "))).toEqual([
      "npm view babel-traverse versions --json",
      "npm view elliptic versions --json",
      "npm view stale-pkg versions --json",
      "npm view fresh-pkg versions --json",
      "npm view offline-pkg versions --json",
    ]);
  });
});

// -- patient test command ------------------------------------------------------

describe("patientTestCommand", () => {
  it("defaults to the coverage test run", () => {
    expect(patientTestCommand({})).toEqual({
      command: "npm test -- --coverage",
      file: "npm",
      args: ["test", "--", "--coverage"],
    });
  });

  it("splits LAZARUS_PATIENT_TEST_COMMAND on spaces, shell-free", () => {
    expect(patientTestCommand({ LAZARUS_PATIENT_TEST_COMMAND: "npm run test-cov" })).toEqual({
      command: "npm run test-cov",
      file: "npm",
      args: ["run", "test-cov"],
    });
  });

  it("falls back to the default when the variable is blank", () => {
    expect(patientTestCommand({ LAZARUS_PATIENT_TEST_COMMAND: "   " }).command).toBe("npm test -- --coverage");
  });
});

// -- patient install command ----------------------------------------------------

describe("patientInstallCommand", () => {
  it("defaults to npm ci with a lockfile and npm install without it", () => {
    expect(patientInstallCommand({}, true)).toEqual({ command: "npm ci", file: "npm", args: ["ci"] });
    expect(patientInstallCommand({}, false)).toEqual({ command: "npm install", file: "npm", args: ["install"] });
  });

  it("splits LAZARUS_PATIENT_INSTALL_COMMAND on spaces, shell-free", () => {
    expect(patientInstallCommand({ LAZARUS_PATIENT_INSTALL_COMMAND: "npm install --legacy-peer-deps" }, false)).toEqual({
      command: "npm install --legacy-peer-deps",
      file: "npm",
      args: ["install", "--legacy-peer-deps"],
    });
  });

  it("falls back to the lockfile default when the variable is blank", () => {
    expect(patientInstallCommand({ LAZARUS_PATIENT_INSTALL_COMMAND: "   " }, true).command).toBe("npm ci");
  });
});

// -- checkout path -------------------------------------------------------------

describe("patientCheckoutPath", () => {
  it("derives the path from the configured repo URL, never hardcoded", () => {
    const config = { targetRepoUrl: "https://github.com/Swastikkkkk/request.git", targetBranch: "master" };
    expect(patientCheckoutPath(config)).toBe(path.join("workspace", "target", "request"));
    expect(repoNameFromUrl(config.targetRepoUrl)).toBe("request");
    expect(repoNameFromUrl("git@github.com:Swastikkkkk/request")).toBe("request");
    expect(repoNameFromUrl("https://github.com/Swastikkkkk/lazarus/")).toBe("lazarus");
  });
});

// -- parseFailedTestNames ----------------------------------------------------

describe("parseFailedTestNames", () => {
  it("parses TAP-style 'not ok' lines", () => {
    const output = `TAP version 13
not ok 1 should work
not ok 2 - should also work
ok 3 passes
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["should also work", "should work"]);
  });

  it("parses vitest FAIL lines", () => {
    const output = `FAIL  src/test.ts > should fail
  × should fail
  ✓ should pass
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["should fail", "should fail"]);
  });

  it("parses mocha failing test lines", () => {
    const output = `  1) should fail
  2) should also fail
  3 passing
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["should also fail", "should fail"]);
  });

  it("keeps duplicates and sorts names", () => {
    const output = `not ok 1 should work
not ok 2 should work
not ok 3 another test
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["another test", "should work", "should work"]);
  });

  it("caps at 500 names", () => {
    const lines = Array.from({ length: 600 }, (_, i) => `not ok ${i} test ${i}`).join("\n");
    const names = parseFailedTestNames(lines);
    expect(names.length).toBe(500);
  });

  it("returns empty array for empty output", () => {
    expect(parseFailedTestNames("")).toEqual([]);
  });

  it("parses TAP header lines and prefixes failures", () => {
    const output = `# Suite A
not ok 1 assertion one
not ok 2 assertion two
# Suite B
not ok 3 assertion three
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual([
      "Suite A > assertion one",
      "Suite A > assertion two",
      "Suite B > assertion three",
    ]);
  });

  it("ignores summary header lines like # tests, # pass, # fail, # ok, # skip, # todo", () => {
    const output = `# tests 5
# pass 3
# fail 2
not ok 1 should work
# ok 1
not ok 2 another fail
# skip 1
# todo 1
`;
    const names = parseFailedTestNames(output);
    // No header seen before first failure, so no prefix
    // Then # ok, # skip, # todo are ignored, so still no header
    // Names are sorted alphabetically
    expect(names).toEqual(["another fail", "should work"]);
  });

  it("same assertion under two different headers gives two different names", () => {
    const output = `# Module A
not ok 1 should work
# Module B
not ok 2 should work
`;
    const names = parseFailedTestNames(output);
    expect(names).toEqual(["Module A > should work", "Module B > should work"]);
  });

  it("header persists until next non-summary header", () => {
    const output = `# Suite A
not ok 1 first
# summary line
not ok 2 second
# Suite B
not ok 3 third
`;
    const names = parseFailedTestNames(output);
    // "# summary line" is not a summary prefix, so it becomes the new header
    expect(names).toEqual([
      "Suite A > first",
      "Suite B > third",
      "summary line > second",
    ]);
  });
});

// -- parseFailedTestGroups --------------------------------------------------

describe("parseFailedTestGroups", () => {
  const REPO = "/repo";

  it("groups the failures of three test files, sorted by file, unknown files first", () => {
    const output = [
      "TAP version 13",
      "# Form data suite",
      "not ok 314 should be equal",
      "  ---",
      "    operator: equal",
      "    expected: 200",
      "    actual:   400",
      "    at: Request._callback (/repo/tests/test-form-data.js:114:9)",
      "    stack: |-",
      "      Error: should be equal",
      "          at Request._callback (/repo/tests/test-form-data.js:114:9)",
      "  ...",
      "not ok 315 should be equal",
      "  ---",
      "    actual: 401",
      "    at: Request._callback (/repo/tests/test-form-data.js:200:9)",
      "  ...",
      "# HTTPS suite",
      "not ok 7 should connect",
      "  ---",
      "    actual:   self signed certificate",
      "    at: TLSSocket.constructSecureContext (/repo/lib/https.js:55:12)",
      "    stack: |-",
      "      Error: should connect",
      "          at TLSSocket.constructSecureContext (/repo/lib/https.js:55:12)",
      "          at Test.<anonymous> (/repo/tests/test-https.js:88:3)",
      "  ...",
      "# Socket suite",
      "not ok 9 should keep the socket open",
      "  ---",
      "    actual: socket closed",
      "    at: Test.<anonymous> (/repo/test/socket.test.js:42:7)",
      "  ...",
      "# Orphan suite",
      "not ok 12 nothing to point at",
      "  ---",
      "    actual: boom",
      "    at: Test.<anonymous> (/repo/lib/request.js:12:1)",
      "  ...",
      "# Dependency suite",
      "not ok 13 library leak",
      "  ---",
      "    actual: nope",
      "    at: Test.<anonymous> (/repo/node_modules/tape/lib/results.js:9:9)",
      "  ...",
      "1..13",
    ].join("\n");

    const groups = parseFailedTestGroups(output, REPO);

    expect(groups).toEqual([
      {
        file: "",
        names: ["Orphan suite > nothing to point at", "Dependency suite > library leak"],
        errors: ["boom", "nope"],
      },
      { file: "test/socket.test.js", names: ["Socket suite > should keep the socket open"], errors: ["socket closed"] },
      {
        file: "tests/test-form-data.js",
        names: ["Form data suite > should be equal", "Form data suite > should be equal"],
        errors: ["400", "401"],
      },
      { file: "tests/test-https.js", names: ["HTTPS suite > should connect"], errors: ["self signed certificate"] },
    ]);
  });

  it("reads the stack lines when the at: line points at library code", () => {
    const output = [
      "not ok 1 should work",
      "  ---",
      "    at: exports.parse (/repo/lib/parser.js:10:5)",
      "    stack: |-",
      "      Error: should work",
      "          at exports.parse (/repo/lib/parser.js:10:5)",
      "          at Context.<anonymous> (/repo/tests/test-parser.js:20:3)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-parser.js", names: ["should work"], errors: [] },
    ]);
  });

  it("puts failures with no test path in the empty-file group", () => {
    const output = [
      "not ok 1 crash",
      "  ---",
      "    actual: ECONNREFUSED",
      "    at: startServer (/repo/lib/server.js:3:1)",
      "  ...",
      "not ok 2 repo root",
      "  ---",
      "    at: Test.<anonymous> (/repo)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "", names: ["crash", "repo root"], errors: ["ECONNREFUSED"] },
    ]);
  });

  it("reads relative paths against the repo path", () => {
    const output = [
      "not ok 1 should work",
      "  ---",
      "    at: Test.<anonymous> (tests/test-relative.js:3:1)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-relative.js", names: ["should work"], errors: [] },
    ]);
  });

  it("accepts *.test.js and *.spec.js files anywhere in the repo", () => {
    const output = [
      "not ok 1 spec case",
      "  ---",
      "    at: Test.<anonymous> (/repo/specs/unit.spec.js:4:4)",
      "  ...",
      "not ok 2 test case",
      "  ---",
      "    at: Test.<anonymous> (/repo/helpers/util.test.js:5:5)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "helpers/util.test.js", names: ["test case"], errors: [] },
      { file: "specs/unit.spec.js", names: ["spec case"], errors: [] },
    ]);
  });

  it("skips node_modules and paths outside the repo", () => {
    const output = [
      "not ok 1 outside",
      "  ---",
      "    at: Test.<anonymous> (/elsewhere/tests/outside.js:1:1)",
      "  ...",
      "not ok 2 escape",
      "  ---",
      "    at: Test.<anonymous> (../outside/tests/escape.js:1:1)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "", names: ["outside", "escape"], errors: [] },
    ]);
  });

  it("keeps at most 3 distinct actual values per group", () => {
    const block = (name: string, actual: string) =>
      [
        `not ok 1 ${name}`,
        "  ---",
        `    actual: ${actual}`,
        "    at: Test.<anonymous> (/repo/tests/test-many.js:1:1)",
        "  ...",
      ].join("\n");
    const output = ["first", "second", "first", "third", "fourth"]
      .map((value, i) => block(`test ${i}`, value))
      .join("\n");
    const groups = parseFailedTestGroups(output, REPO);
    expect(groups).toHaveLength(1);
    expect(groups[0].errors).toEqual(["first", "second", "third"]);
  });

  it("cuts each actual value to 160 characters", () => {
    const output = [
      "not ok 1 long",
      "  ---",
      `    actual:   ${"x".repeat(200)}`,
      "    at: Test.<anonymous> (/repo/tests/test-many.js:1:1)",
      "  ...",
    ].join("\n");
    const groups = parseFailedTestGroups(output, REPO);
    expect(groups[0].errors).toEqual(["x".repeat(160)]);
  });

  it("takes the first non-empty line of a YAML block value tape prints for long actuals", () => {
    const output = [
      "not ok 12 certificate expired",
      "  ---",
      "    actual: |-",
      "",
      "      { [Error: certificate has expired] code: 'CERT_HAS_EXPIRED' }",
      "        further lines of the block are not kept",
      "    at: Test.<anonymous> (/repo/tests/test-tls.js:9:9)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      {
        file: "tests/test-tls.js",
        names: ["certificate expired"],
        errors: ["{ [Error: certificate has expired] code: 'CERT_HAS_EXPIRED' }"],
      },
    ]);
  });

  it("reads a folded block value (\">-\") the same way", () => {
    const output = [
      "not ok 3 folded",
      "  ---",
      "    actual: >-",
      "      socket hang up",
      "    at: Test.<anonymous> (/repo/tests/test-fold.js:2:2)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-fold.js", names: ["folded"], errors: ["socket hang up"] },
    ]);
  });

  it("holds no error for an empty block value", () => {
    const output = [
      "not ok 1 empty",
      "  ---",
      "    actual: |-",
      "    at: Test.<anonymous> (/repo/tests/test-empty.js:1:1)",
      "  ...",
      "not ok 2 empty folded",
      "  ---",
      "    actual: >",
      "    at: Test.<anonymous> (/repo/tests/test-empty.js:2:2)",
      "  ...",
      "not ok 3 empty value",
      "  ---",
      "    actual:",
      "    at: Test.<anonymous> (/repo/tests/test-empty.js:3:3)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-empty.js", names: ["empty", "empty folded", "empty value"], errors: [] },
    ]);
  });

  it("ends a block at the next TAP record when there is no '  ...' line", () => {
    const output = [
      "not ok 1 first",
      "    at: Test.<anonymous> (/repo/tests/test-a.js:1:1)",
      "ok 2 passes",
      "not ok 3 second",
      "    at: Test.<anonymous> (/repo/tests/test-b.js:2:2)",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-a.js", names: ["first"], errors: [] },
      { file: "tests/test-b.js", names: ["second"], errors: [] },
    ]);
  });

  it("ignores summary header lines like parseFailedTestNames does", () => {
    const output = [
      "# tests 3",
      "# pass 1",
      "# fail 2",
      "not ok 1 should work",
      "  ---",
      "    at: Test.<anonymous> (/repo/tests/test-a.js:1:1)",
      "  ...",
      "# fail 1",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-a.js", names: ["should work"], errors: [] },
    ]);
  });

  it("ignores 'not ok' lines without a number, as parseFailedTestNames does", () => {
    const output = [
      "not ok should not parse",
      "not ok 2 real failure",
      "  ---",
      "    at: Test.<anonymous> (/repo/tests/test-real.js:1:1)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-real.js", names: ["real failure"], errors: [] },
    ]);
  });

  it("reads a stack line whose path, line and column sit in brackets", () => {
    const output = [
      "not ok 1 parenthesised",
      "  ---",
      "    stack: |-",
      "      Error: should work",
      "          at Test.<anonymous> (/repo/tests/test-stack.js:12:3)",
      "  ...",
      "not ok 2 square brackets",
      "  ---",
      "    at: Test.<anonymous> [/repo/tests/test-stack.js:7:1]",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-stack.js", names: ["parenthesised", "square brackets"], errors: [] },
    ]);
  });

  it("reads an at: line holding a Windows-style backslash path", () => {
    const output = [
      "not ok 1 windows path",
      "  ---",
      "    at: Test.<anonymous> (tests\\test-windows.js:10:5)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests\\test-windows.js", names: ["windows path"], errors: [] },
    ]);
  });

  it("takes the first test-file token when a line holds two paths", () => {
    const output = [
      "not ok 1 two paths",
      "  ---",
      "    at: exports.parse (/repo/lib/parser.js:10:5) called from /repo/tests/test-two-paths.js:3:3",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "tests/test-two-paths.js", names: ["two paths"], errors: [] },
    ]);
  });

  it("ignores stack lines that hold no path", () => {
    const output = [
      "not ok 1 crash",
      "  ---",
      "    actual: boom",
      "    at: Test.<anonymous>",
      "    stack: |-",
      "      Error: boom",
      "          at <anonymous>",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      { file: "", names: ["crash"], errors: ["boom"] },
    ]);
  });

  it("reads an actual value, skips an empty one and reads a |- block", () => {
    const output = [
      "not ok 1 valued",
      "  ---",
      "    actual:   the value",
      "    at: Test.<anonymous> (/repo/tests/test-actual.js:1:1)",
      "  ...",
      "not ok 2 empty",
      "  ---",
      "    actual:",
      "    at: Test.<anonymous> (/repo/tests/test-actual.js:2:2)",
      "  ...",
      "not ok 3 block",
      "  ---",
      "    actual: |-",
      "      { [Error: block value] code: 'X' }",
      "    at: Test.<anonymous> (/repo/tests/test-actual.js:3:3)",
      "  ...",
    ].join("\n");
    expect(parseFailedTestGroups(output, REPO)).toEqual([
      {
        file: "tests/test-actual.js",
        names: ["valued", "empty", "block"],
        errors: ["the value", "{ [Error: block value] code: 'X' }"],
      },
    ]);
  });

  it("returns no groups for empty output and for output without failures", () => {
    expect(parseFailedTestGroups("", REPO)).toEqual([]);
    expect(parseFailedTestGroups("TAP version 13\nok 1 passes\n1..1\n", REPO)).toEqual([]);
  });
});

// -- parseLcovGaps ---------------------------------------------------------

describe("parseLcovGaps", () => {
  let repo: string;
  beforeEach(() => {
    repo = path.join(tmpDir, "patient-lcov");
  });

  it("collects the zero-count DA lines of each file, sorted by file", () => {
    const report = [
      "SF:lib/request.js",
      "DA:10,3",
      "DA:74,0",
      "DA:101,0",
      "DA:205,1",
      "LF:4",
      "LH:2",
      "end_of_record",
      "SF:lib/auth.js",
      "DA:23,0",
      "DA:24,0",
      "LF:2",
      "LH:0",
      "end_of_record",
    ].join("\n");
    expect(parseLcovGaps(report, repo)).toEqual([
      { file: "lib/auth.js", lines: [23, 24], total: 2 },
      { file: "lib/request.js", lines: [74, 101], total: 4 },
    ]);
  });

  it("sorts the uncovered lines ascending even when the report lists them out of order", () => {
    const report = "SF:a.js\nDA:30,0\nDA:5,0\nDA:12,0\nend_of_record\n";
    expect(parseLcovGaps(report, repo)).toEqual([{ file: "a.js", lines: [5, 12, 30], total: 3 }]);
  });

  it("skips files with no uncovered line", () => {
    const report = "SF:clean.js\nDA:1,2\nDA:2,7\nend_of_record\n";
    expect(parseLcovGaps(report, repo)).toEqual([]);
  });

  it("skips files outside the repo, node_modules and test files", () => {
    const report = [
      "SF:/elsewhere/out.js",
      "DA:1,0",
      "end_of_record",
      "SF:../outside.js",
      "DA:2,0",
      "end_of_record",
      "SF:node_modules/dep/lib.js",
      "DA:3,0",
      "end_of_record",
      "SF:lib/node_modules/nested.js",
      "DA:4,0",
      "end_of_record",
      "SF:test/test-lib.js",
      "DA:5,0",
      "end_of_record",
      "SF:tests/test-auth.js",
      "DA:6,0",
      "end_of_record",
      "SF:lib/request.test.js",
      "DA:7,0",
      "end_of_record",
      "SF:lib/oauth.spec.js",
      "DA:8,0",
      "end_of_record",
      "SF:lib/ok.js",
      "DA:9,0",
      "end_of_record",
    ].join("\n");
    expect(parseLcovGaps(report, repo)).toEqual([{ file: "lib/ok.js", lines: [9], total: 1 }]);
  });

  it("makes an absolute SF path inside the repo relative to it", () => {
    const report = `SF:${repo}/lib/ok.js\nDA:9,0\nend_of_record\n`;
    expect(parseLcovGaps(report, repo)).toEqual([{ file: "lib/ok.js", lines: [9], total: 1 }]);
  });

  it("merges two records for one file: the uncovered lines union, the totals add", () => {
    const report = [
      "SF:lib/ok.js",
      "DA:9,0",
      "DA:10,1",
      "end_of_record",
      "SF:lib/ok.js",
      "DA:9,0",
      "DA:20,0",
      "end_of_record",
    ].join("\n");
    expect(parseLcovGaps(report, repo)).toEqual([{ file: "lib/ok.js", lines: [9, 20], total: 4 }]);
  });

  it("skips DA lines before any SF, malformed DA lines and an empty SF, and closes the last record at the end", () => {
    const report = [
      "DA:1,0",
      "end_of_record",
      "SF:",
      "DA:2,0",
      "end_of_record",
      "SF:lib/ok.js",
      "DA:not a line",
      "DA:3,x",
      "DA:4,0",
    ].join("\n");
    // No end_of_record for the last record: it closes at the end of the report.
    expect(parseLcovGaps(report, repo)).toEqual([{ file: "lib/ok.js", lines: [4], total: 1 }]);
  });

  it("returns no gaps for an empty or gap-free report", () => {
    expect(parseLcovGaps("", repo)).toEqual([]);
    expect(parseLcovGaps("TN:\nSF:lib/ok.js\nend_of_record\n", repo)).toEqual([]);
  });
});

// -- buildVitals coverage gaps ----------------------------------------------

describe("buildVitals coverage gaps", () => {
  /** A runner that writes the lcov report when it runs the patient's tests. */
  function runnerWritingReport(report: string, repoPath: string): CommandRunner {
    return async (file, args) => {
      const key = [file, ...args].join(" ");
      const outcome = PLAIN_RESPONSES[key];
      if (outcome === undefined) {
        throw new Error(`unexpected command: ${key}`);
      }
      if (key === "npm test -- --coverage") {
        await fs.mkdir(path.join(repoPath, "coverage"), { recursive: true });
        await fs.writeFile(path.join(repoPath, "coverage", "lcov.info"), report, "utf8");
      }
      return outcome;
    };
  }

  it("reads the gaps of the lcov report the test run left behind", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    const runner = runnerWritingReport("SF:lib/request.js\nDA:74,0\nDA:75,3\nend_of_record\n", repoPath);

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner,
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });

    expect(vitals.tests.coverageGaps).toEqual([{ file: "lib/request.js", lines: [74], total: 2 }]);
  });

  it("deletes a stale lcov.info before the test run, so stale gaps never reach the vitals", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    await fs.mkdir(path.join(repoPath, "coverage"), { recursive: true });
    await fs.writeFile(
      path.join(repoPath, "coverage", "lcov.info"),
      "SF:lib/gone.js\nDA:1,0\nend_of_record\n",
      "utf8",
    );

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner: fakeRunner(PLAIN_RESPONSES),
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });

    // The runner writes no report: the stale one was deleted before the run,
    // and nothing was read after it.
    expect(vitals.tests.coverageGaps).toBeUndefined();
    await expect(fs.stat(path.join(repoPath, "coverage", "lcov.info"))).rejects.toThrow();
  });

  it("leaves the tests result without coverageGaps when the report cannot be read", async () => {
    const repoPath = await writePatient({ build: "true", test: "true" });
    // A directory where the lcov file should be: neither removable nor readable.
    await fs.mkdir(path.join(repoPath, "coverage", "lcov.info"), { recursive: true });

    const vitals = await buildVitals({
      repoPath,
      env: NIGHT_ENV,
      runner: fakeRunner(PLAIN_RESPONSES),
      sonar: { fetchImpl: fakeFetch(SONAR_MEASURES).impl },
    });

    expect(vitals.tests.coverageGaps).toBeUndefined();
  });
});
