import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { loadConfig, type LazarusConfig } from "../config.js";
import { JsonlLogger } from "../log/jsonl-logger.js";
import { CheckpointStore, type CheckpointRecord } from "../state/checkpoint-store.js";

/**
 * Triage admits the patient: it runs the build, the tests, npm audit, npm
 * outdated and reads the SonarQube Cloud measures of the patient project, and
 * records the vitals. Every command and fetch goes through an injected runner,
 * so the parsing logic can be tested without a network or a real patient.
 *
 * Each step writes an event to the JSONL logger and a checkpoint through the
 * CheckpointStore (Omega's durable run store): a crash in the middle resumes
 * at the next unfinished step and does not redo finished ones.
 */

export const TRIAGE_JOB = "triage";

/** The steps of one triage admission, in the order they run. */
export const TRIAGE_STEPS = ["install", "build", "tests", "audit", "outdated", "sonar"] as const;
export type TriageStep = (typeof TRIAGE_STEPS)[number];

/** The diagnosis step name for checkpointing. */
export const TRIAGE_DIAGNOSIS_STEP = "diagnosis";

/** How much command output a vitals record keeps (checkpoints hold it on disk). */
const OUTPUT_TAIL_CHARS = 2000;

/** One command's outcome. exitCode is null when the command never ran (ENOENT, EACCES...). */
export interface CommandOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** True when the time limit cut the command short; absent or false otherwise. */
  timedOut?: boolean;
}

/** Injected command runner: how buildVitals runs every command. */
export type CommandRunner = (file: string, args: readonly string[], cwd: string) => Promise<CommandOutcome>;

/** The command time limit used when LAZARUS_COMMAND_TIMEOUT_MINUTES is unset. */
export const DEFAULT_COMMAND_TIMEOUT_MINUTES = 15;

/** Grace between SIGTERM and SIGKILL when a timed-out group refuses to die. */
export const COMMAND_TIMEOUT_KILL_GRACE_MS = 10_000;

/** The patient test command used when LAZARUS_PATIENT_TEST_COMMAND is unset. */
export const DEFAULT_PATIENT_TEST_COMMAND = "npm test -- --coverage";

/** The patient's test command, split for a shell-free execFile call. */
export interface PatientTestCommand {
  /** The full command line, as it would be written in a shell. */
  command: string;
  /** The executable to run. */
  file: string;
  /** The arguments, already split on spaces. */
  args: string[];
}

/**
 * The patient's test command: LAZARUS_PATIENT_TEST_COMMAND is a shell-free
 * command line split on spaces ("npm run test-cov"); the default is the
 * coverage test run. Triage and the Verifier both run this, so the baseline
 * and the job run are compared like for like.
 */
export function patientTestCommand(env: NodeJS.ProcessEnv): PatientTestCommand {
  const configured = env.LAZARUS_PATIENT_TEST_COMMAND?.trim();
  const parts = (configured === undefined || configured === "" ? DEFAULT_PATIENT_TEST_COMMAND : configured)
    .split(/\s+/)
    .filter((part) => part !== "");
  const [file, ...args] = parts;
  return { command: parts.join(" "), file: file ?? "npm", args };
}

/** The patient's install command, split for a shell-free execFile call. */
export interface PatientInstallCommand {
  /** The full command line, as it would be written in a shell. */
  command: string;
  /** The executable to run. */
  file: string;
  /** The arguments, already split on spaces. */
  args: string[];
}

/**
 * The patient's install command: LAZARUS_PATIENT_INSTALL_COMMAND is a
 * shell-free command line split on spaces ("npm install --legacy-peer-deps");
 * when unset, npm ci runs with a lockfile and npm install without it. Triage
 * and the Verifier both run this, so the baseline and the job installs are
 * like for like.
 */
export function patientInstallCommand(
  env: NodeJS.ProcessEnv,
  hasLockfile: boolean,
): PatientInstallCommand {
  const configured = env.LAZARUS_PATIENT_INSTALL_COMMAND?.trim();
  const fallback = hasLockfile ? "npm ci" : "npm install";
  const parts = (configured === undefined || configured === "" ? fallback : configured)
    .split(/\s+/)
    .filter((part) => part !== "");
  const [file, ...args] = parts;
  return { command: parts.join(" "), file: file ?? "npm", args };
}

/** How much output one command's stream keeps, like the old execFile maxBuffer. */
const MAX_COMMAND_STREAM_CHARS = 32 * 1024 * 1024;

/**
 * The time limit for one command: LAZARUS_COMMAND_TIMEOUT_MINUTES must be a
 * positive integer; unset or empty means the default. A hanging test suite or
 * a stalled server would otherwise block the whole night.
 */
export function readCommandTimeoutMinutes(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.LAZARUS_COMMAND_TIMEOUT_MINUTES?.trim();
  if (raw === undefined || raw === "") {
    return DEFAULT_COMMAND_TIMEOUT_MINUTES;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw new Error("LAZARUS_COMMAND_TIMEOUT_MINUTES must be a positive integer");
  }
  return value;
}

/**
 * Runs one command with node:child_process spawn, no shell, in its own
 * process group. A non-zero exit is a result, not an exception: the vitals
 * must record it. The command is bound by a time limit
 * (readCommandTimeoutMinutes, default 15 minutes): when the limit passes, the
 * whole process group is SIGTERMed and, ten seconds later if anything is
 * still alive, SIGKILLed, so test servers and child processes die with it. A
 * timed-out command resolves with exitCode null, the output collected so far,
 * stderr ending in a "timed out after N minutes" line and timedOut: true.
 */
export function runCommand(
  file: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<CommandOutcome> {
  const timeoutMinutes = readCommandTimeoutMinutes(env);
  const timeoutMs = timeoutMinutes * 60 * 1000;
  return new Promise((resolve) => {
    const child = spawn(file, [...args], {
      cwd,
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let stdoutBudget = MAX_COMMAND_STREAM_CHARS;
    let stderrBudget = MAX_COMMAND_STREAM_CHARS;
    let settled = false;
    let timedOut = false;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;

    // Signal the whole group: the detached child leads it. Platforms without
    // process groups fall back to the child alone.
    const stopGroup = (signal: NodeJS.Signals): void => {
      if (child.pid === undefined) {
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {
        try {
          child.kill(signal);
        } catch {
          // The process is already gone; nothing left to signal.
        }
      }
    };

    const clearTimers = (): void => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    timeoutTimer = setTimeout(() => {
      timedOut = true;
      stopGroup("SIGTERM");
      // SIGTERM ignored or a child holds the output pipes: after the grace the
      // command is still alive, so kill the rest of the group.
      killTimer = setTimeout(() => {
        if (!settled) {
          stopGroup("SIGKILL");
        }
      }, COMMAND_TIMEOUT_KILL_GRACE_MS);
    }, timeoutMs);

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const take = chunk.slice(0, stdoutBudget);
      stdout += take;
      stdoutBudget -= take.length;
    });
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      const take = chunk.slice(0, stderrBudget);
      stderr += take;
      stderrBudget -= take.length;
    });

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      // null: the process never ran (ENOENT, EACCES, ...); its message is the only evidence.
      resolve({ exitCode: null, stdout, stderr: `${error.message}\n` });
    });

    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      if (timedOut) {
        const line = `timed out after ${timeoutMinutes} minutes`;
        resolve({
          exitCode: null,
          stdout,
          stderr: stderr === "" || stderr.endsWith("\n") ? `${stderr}${line}\n` : `${stderr}\n${line}\n`,
          timedOut: true,
        });
        return;
      }
      if (code !== null) {
        resolve({ exitCode: code, stdout, stderr });
        return;
      }
      // Killed by a signal without the time limit (an external kill, OOM...):
      // like the old execFile path, exitCode null with the message as evidence.
      resolve({
        exitCode: null,
        stdout,
        stderr: `Command failed: ${[file, ...args].join(" ")}\n${stderr}\n`,
      });
    });
  });
}

/** Where the patient's checkout lives inside the workspace, derived from config, never hardcoded. */
export function patientCheckoutPath(config: LazarusConfig, workspaceDir = "workspace"): string {
  return path.join(workspaceDir, "target", repoNameFromUrl(config.targetRepoUrl));
}

/** The repo name from a git URL (https or scp-like), without its .git suffix. */
export function repoNameFromUrl(url: string): string {
  const withoutGit = url.trim().replace(/\.git\/?$/i, "");
  const last = withoutGit.split(/[\\/:]/).filter((part) => part !== "").pop();
  return last ?? "patient";
}

// ---------------------------------------------------------------------------
// npm audit
// ---------------------------------------------------------------------------

export type Severity = "info" | "low" | "moderate" | "high" | "critical";

const SEVERITIES: readonly Severity[] = ["info", "low", "moderate", "high", "critical"];

export interface AuditCounts {
  info: number;
  low: number;
  moderate: number;
  high: number;
  critical: number;
}

export interface AuditResult {
  /** Vulnerability counts by severity. */
  counts: AuditCounts;
  /** Package names that carry advisories of their own, sorted. */
  packages: string[];
  /** Optional per-package details for npm >= 7 vulnerabilities format. */
  details?: Record<string, AuditDetail>;
  /**
   * Every package npm audit lists under vulnerabilities, via-only ones
   * included (npm >= 7 format): the whole chain a leaf's advisory comes
   * through. The planner walks it from a leaf up to its direct parent when a
   * leaf has no patched version and no intermediate is visible in details.
   */
  chain?: Record<string, AuditChainEntry>;
}

/** One package's place in the npm audit chain, recorded for every listed package. */
export interface AuditChainEntry {
  /** The entry's own severity; "moderate" when the entry carried none. */
  severity: Severity;
  /** The entry's own vulnerable range, as npm lists it; "*" when it listed none. */
  range: string;
  /** The packages that depend on this one, as npm lists them in `effects`. */
  effects: string[];
  /** Whether the package is a direct dependency of the project. */
  isDirect: boolean;
  /** True when the via list holds no advisory objects: the package is vulnerable only through its dependencies. */
  viaOnly: boolean;
  /** Fix availability as npm lists it, normalized like the details' fixAvailable. */
  fixAvailable: AuditDetail["fixAvailable"];
}

export interface AuditDetail {
  /** Whether the package is a direct dependency of the project. */
  isDirect: boolean;
  /** Package names this vulnerability comes through (transitive path), at most 3. */
  via: string[];
  /** Fix availability: false, true, or { name, version, isSemVerMajor, isDowngrade? }. */
  fixAvailable: false | true | { name: string; version: string; isSemVerMajor: boolean; isDowngrade?: boolean };
  /** Direct dependencies that pull this vulnerable package in (walked from effects upward). */
  directParents: string[];
  /** Whether every direct parent is a devDependency. */
  directParentsAreDev: boolean;
  /** The vulnerability's own severity. */
  severity: Severity;
  /** The vulnerable version range from the advisory (e.g., "<1.2.3", ">=1.0.0 <2.0.0"). */
  vulnerableRange: string;
  /** Whether any published version exists outside the advisory range. */
  patchedVersionExists: true | false | "unknown";
}

/**
 * Parses `npm audit --json` output. Handles npm >= 7 (vulnerabilities keyed by
 * package name, counts in metadata.vulnerabilities) and the npm 6 legacy
 * format (advisories keyed by advisory id). Empty or unparseable output is
 * zero findings, not an error.
 */
export function parseAudit(raw: string): AuditResult {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { counts: zeroCounts(), packages: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { counts: zeroCounts(), packages: [] };
  }
  if (typeof parsed !== "object" || parsed === null) {
    return { counts: zeroCounts(), packages: [] };
  }
  const body = parsed as Record<string, unknown>;
  const precounted = metadataCounts(body.metadata);

  const vulnerabilities = body.vulnerabilities;
  if (isPlainObject(vulnerabilities)) {
    return auditFromVulnerabilities(vulnerabilities, precounted);
  }
  const advisories = body.advisories;
  if (isPlainObject(advisories)) {
    return auditFromAdvisories(advisories, precounted);
  }
  return { counts: zeroCounts(), packages: [] };
}

/**
 * Extracts the first numeric segment from a version/range string after stripping
 * leading spaces, ^, ~, >, =, v. Returns NaN if no leading number is found.
 */
function firstNumber(version: string): number {
  const stripped = version.trim().replace(/^[\s^~>=v]+/, "");
  const match = stripped.match(/^(\d+)/);
  return match ? Number(match[1]) : Number.NaN;
}

/**
 * Marks audit details whose fixAvailable version is older (by major number) than
 * the version range declared in package.json. Returns a new AuditResult without
 * mutating the input. Non-object fixAvailable, missing package.json entries, or
 * unparsable versions are left unchanged (not treated as downgrades).
 */
export function markAuditDowngrades(audit: AuditResult, packageJson: unknown): AuditResult {
  if (!isPlainObject(packageJson)) {
    return audit;
  }
  const pkg = packageJson as Record<string, unknown>;
  const depMaps = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
    .map((k) => pkg[k])
    .filter(isPlainObject) as Record<string, string>[];
  
  function declaredVersion(name: string): string | undefined {
    for (const map of depMaps) {
      if (Object.prototype.hasOwnProperty.call(map, name)) {
        return map[name];
      }
    }
    return undefined;
  }

  if (!audit.details) {
    return audit;
  }

  const newDetails: Record<string, AuditDetail> = {};
  let changed = false;
  for (const [name, detail] of Object.entries(audit.details)) {
    const fix = detail.fixAvailable;
    if (fix && typeof fix === "object" && fix.name && fix.version) {
      const declared = declaredVersion(fix.name);
      if (declared !== undefined) {
        const declaredMajor = firstNumber(declared);
        const fixMajor = firstNumber(fix.version);
        if (!Number.isNaN(declaredMajor) && !Number.isNaN(fixMajor) && declaredMajor > fixMajor) {
          newDetails[name] = { ...detail, fixAvailable: { ...fix, isDowngrade: true } };
          changed = true;
          continue;
        }
      }
    }
    newDetails[name] = detail;
  }
  if (!changed) {
    return audit;
  }
  return { ...audit, details: newDetails };
}

function auditFromVulnerabilities(
  vulnerabilities: Record<string, unknown>,
  precounted: AuditCounts | null,
): AuditResult {
  const counts = precounted ?? zeroCounts();
  const packages: string[] = [];
  const details: Record<string, AuditDetail> = {};
  const chain: Record<string, AuditChainEntry> = {};
  for (const [name, entry] of Object.entries(vulnerabilities)) {
    if (!isPlainObject(entry)) {
      continue;
    }
    // A package has its own advisory if it has a severity at the top level.
    // The `via` array can contain objects (advisory details) or strings (dependency chain).
    // A string `via` names a dependency the package is vulnerable through; an
    // object `via` is an advisory against this package itself.
    const via = entry.via;
    const hasOwnAdvisory = Array.isArray(via) && via.some((v) => typeof v === "object" && v !== null);
    // Every listed package rides in the chain, via-only ones included: their
    // advisories are only "via" their dependencies, so they get no details
    // entry, but the planner needs them to walk a chain from a leaf up to its
    // direct parent when a leaf has no patched version.
    chain[name] = {
      severity: asSeverity(entry.severity) ?? "moderate",
      range: typeof entry.range === "string" ? entry.range : "*",
      effects: Array.isArray(entry.effects)
        ? entry.effects.filter((effect): effect is string => typeof effect === "string")
        : [],
      isDirect: entryIsDirect(entry),
      viaOnly: !hasOwnAdvisory,
      fixAvailable: normalizeFixAvailable(entry.fixAvailable),
    };
    if (!hasOwnAdvisory) {
      continue;
    }
    const severity = asSeverity(entry.severity);
    packages.push(name);
    if (precounted === null && severity !== undefined) {
      counts[severity] += 1;
    }
    // Extract details for npm >= 7 vulnerabilities format
    const viaStrings = Array.isArray(via)
      ? via.filter((v): v is string => typeof v === "string").slice(0, 3)
      : [];
    // Extract vulnerable range from advisory objects in via
    // If no advisory object has a range, use the entry's top-level `range` field
    let vulnerableRange = "*";
    if (Array.isArray(via)) {
      for (const v of via) {
        if (isPlainObject(v) && typeof (v as Record<string, unknown>).range === "string") {
          vulnerableRange = (v as Record<string, unknown>).range as string;
          break;
        }
      }
    }
    if (vulnerableRange === "*" && typeof entry.range === "string") {
      vulnerableRange = entry.range;
    }
    const fixDetail = normalizeFixAvailable(entry.fixAvailable);
    const isDirect = entryIsDirect(entry);
    // directParents: walk effects upward to find direct dependencies
    const directParents = findDirectParentsByEffects(vulnerabilities, name);
    // Determine if all direct parents are devDependencies
    // This will be computed later in buildVitals when package.json is available
    const directParentsAreDev = false; // placeholder, updated in buildVitals
    // severity is already declared above from asSeverity(entry.severity)
    details[name] = { isDirect, via: viaStrings, fixAvailable: fixDetail, directParents, directParentsAreDev, severity: severity ?? "moderate", vulnerableRange, patchedVersionExists: "unknown" };
  }
  return { counts, packages: packages.sort(compareStrings), details, chain };
}

/**
 * Normalizes npm's fixAvailable to the recorded form: true, false, or the fix
 * object npm lists (name, version, isSemVerMajor). Anything else npm sends is
 * recorded as false.
 */
function normalizeFixAvailable(value: unknown): AuditDetail["fixAvailable"] {
  if (value === true) {
    return true;
  }
  if (isPlainObject(value)) {
    const fa = value as Record<string, unknown>;
    if (typeof fa.name === "string" && typeof fa.version === "string" && typeof fa.isSemVerMajor === "boolean") {
      return { name: fa.name, version: fa.version, isSemVerMajor: fa.isSemVerMajor };
    }
  }
  return false;
}

/** isDirect: prefer the explicit field, otherwise infer from nodes (empty = direct). */
function entryIsDirect(entry: Record<string, unknown>): boolean {
  if (typeof entry.direct === "boolean") {
    return entry.direct;
  }
  if (Array.isArray(entry.nodes)) {
    return entry.nodes.length === 0;
  }
  return false;
}

function auditFromAdvisories(
  advisories: Record<string, unknown>,
  precounted: AuditCounts | null,
): AuditResult {
  const counts = precounted ?? zeroCounts();
  const packages: string[] = [];
  for (const entry of Object.values(advisories)) {
    if (!isPlainObject(entry)) {
      continue;
    }
    const name = entry.module_name;
    if (typeof name !== "string" || name === "") {
      continue;
    }
    packages.push(name);
    if (precounted === null) {
      const severity = asSeverity(entry.severity);
      if (severity !== undefined) {
        counts[severity] += 1;
      }
    }
  }
  return { counts, packages: packages.sort(compareStrings), details: {} };
}

/** npm puts severity totals in metadata.vulnerabilities; prefer them when present. */
function metadataCounts(metadata: unknown): AuditCounts | null {
  if (!isPlainObject(metadata) || !isPlainObject(metadata.vulnerabilities)) {
    return null;
  }
  const counts = zeroCounts();
  let sawAny = false;
  for (const severity of SEVERITIES) {
    const value = (metadata.vulnerabilities as Record<string, unknown>)[severity];
    if (typeof value === "number" && Number.isFinite(value)) {
      counts[severity] = value;
      sawAny = true;
    }
  }
  return sawAny ? counts : null;
}

function asSeverity(value: unknown): Severity | undefined {
  return SEVERITIES.find((severity) => severity === value);
}

function zeroCounts(): AuditCounts {
  return { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
}

/**
 * Finds the direct dependencies that pull in a vulnerable package by walking
 * the `effects` field upward (effects lists the packages that depend on this one)
 * until reaching entries with `isDirect: true`. A direct package is its own parent.
 * Guards against cycles. When an effect name is not in the vulnerabilities map,
 * stops there and records that name. Returns unique direct parents (deduped).
 */
export function findDirectParentsByEffects(
  vulnerabilities: Record<string, unknown>,
  packageName: string,
  visited: Set<string> = new Set(),
): string[] {
  if (visited.has(packageName)) {
    return [];
  }
  visited.add(packageName);

  const entry = vulnerabilities[packageName];
  if (!entry || typeof entry !== "object") {
    // Effect name not in vulnerabilities map: record it and stop
    return [packageName];
  }

  const obj = entry as Record<string, unknown>;
  const isDirect = typeof obj.isDirect === "boolean" && obj.isDirect;
  if (isDirect) {
    return [packageName];
  }

  const effects = obj.effects;
  if (!Array.isArray(effects) || effects.length === 0) {
    return [];
  }

  const parents: string[] = [];
  for (const effect of effects) {
    if (typeof effect !== "string") continue;
    const effectParents = findDirectParentsByEffects(vulnerabilities, effect, new Set(visited));
    parents.push(...effectParents);
  }
  // Deduplicate while preserving order
  return [...new Set(parents)];
}

/**
 * @deprecated Use findDirectParentsByEffects instead.
 * Finds the direct dependencies that pull in a vulnerable package by walking
 * the npm audit dependency chain (nodes or via strings).
 * Returns the first package in the chain that is a direct dependency of the project.
 */
export function findDirectParents(entry: Record<string, unknown>, viaStrings: string[], isDirect: boolean): string[] {
  const parents: string[] = [];
  // If this is a direct dependency, it is its own direct parent
  if (isDirect) {
    const name = entry.name;
    if (typeof name === "string" && name !== "") {
      parents.push(name);
    }
    return parents;
  }
  // Prefer nodes array (full chain from root to vulnerable package)
  const nodes = entry.nodes;
  if (Array.isArray(nodes) && nodes.length > 0) {
    // The first element of nodes is the top-level dependency
    const first = nodes[0];
    if (typeof first === "string" && first !== "") {
      parents.push(first);
    }
  } else if (viaStrings.length > 0) {
    // Fall back to via strings (transitive path)
    // The first string in via is typically the direct parent
    const first = viaStrings[0];
    if (first !== "") {
      parents.push(first);
    }
  }
  return parents;
}

/**
 * Parses a version range string into a list of range objects.
 * Supports forms: "*", "<x", "<=x", ">=a <b", ">=a <=b", and "||" lists.
 * Returns an array of range objects, each with { operator, version }.
 * For "||" lists, returns multiple range objects (any match = vulnerable).
 */
export function parseVersionRange(range: string): Array<{ operator: string; version: string }> {
  const trimmed = range.trim();
  if (trimmed === "*" || trimmed === "") {
    return [{ operator: "*", version: "0.0.0" }];
  }
  const alternatives = trimmed.split("||").map((s) => s.trim());
  const ranges: Array<{ operator: string; version: string }> = [];
  for (const alt of alternatives) {
    const parts = alt.trim().split(/\s+/);
    if (parts.length === 1) {
      const match = parts[0].match(/^([<>=!]+)([^<>=!].*)$/);
      if (match) {
        ranges.push({ operator: match[1], version: match[2] });
      }
    } else if (parts.length === 2) {
      const match1 = parts[0].match(/^([<>=!]+)([^<>=!].*)$/);
      const match2 = parts[1].match(/^([<>=!]+)([^<>=!].*)$/);
      if (match1 && match2) {
        ranges.push({ operator: match1[1], version: match1[2] });
        ranges.push({ operator: match2[1], version: match2[2] });
      }
    }
  }
  return ranges;
}

/**
 * Compares two semantic version strings.
 * Returns -1 if a < b, 0 if a == b, 1 if a > b.
 * Handles basic semver (major.minor.patch) ignoring pre-release/build metadata.
 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const cleaned = v.replace(/^[^0-9]*/, "").split(/[.-]/);
    return [
      Number.parseInt(cleaned[0] ?? "0", 10),
      Number.parseInt(cleaned[1] ?? "0", 10),
      Number.parseInt(cleaned[2] ?? "0", 10),
    ];
  };
  const [aMaj, aMin, aPat] = parse(a);
  const [bMaj, bMin, bPat] = parse(b);
  if (aMaj !== bMaj) return aMaj > bMaj ? 1 : -1;
  if (aMin !== bMin) return aMin > bMin ? 1 : -1;
  if (aPat !== bPat) return aPat > bPat ? 1 : -1;
  return 0;
}

/**
 * Checks if a version satisfies a parsed range.
 */
export function versionSatisfiesRange(version: string, ranges: Array<{ operator: string; version: string }>): boolean {
  for (const range of ranges) {
    const cmp = compareVersions(version, range.version);
    switch (range.operator) {
      case "*":
        return true;
      case "<":
        if (cmp >= 0) return false;
        break;
      case "<=":
        if (cmp > 0) return false;
        break;
      case ">":
        if (cmp <= 0) return false;
        break;
      case ">=":
        if (cmp < 0) return false;
        break;
      case "!=":
      case "!==":
        if (cmp === 0) return false;
        break;
      default:
        return true;
    }
  }
  return true;
}

/**
 * Checks if any published version of a package is outside the vulnerable range.
 * Runs `npm view <name> versions --json` through the command runner.
 * Returns true if a patched version exists, false if all versions are vulnerable,
 * "unknown" if the check could not be performed.
 */
export async function checkPatchedVersionExists(
  runner: CommandRunner,
  repoPath: string,
  packageName: string,
  vulnerableRange: string,
): Promise<true | false | "unknown"> {
  try {
    const outcome = await runner("npm", ["view", packageName, "versions", "--json"], repoPath);
    if (outcome.exitCode !== 0) {
      return "unknown";
    }
    const versions = JSON.parse(outcome.stdout.trim());
    if (!Array.isArray(versions) || versions.length === 0) {
      return "unknown";
    }
    const ranges = parseVersionRange(vulnerableRange);
    for (const version of versions) {
      if (typeof version === "string" && !versionSatisfiesRange(version, ranges)) {
        return true;
      }
    }
    return false;
  } catch {
    return "unknown";
  }
}

/**
 * Fills patchedVersionExists for every audit detail (every package with its
 * own advisory), whatever fixAvailable says: a downgrade fix or a true fix
 * does not prove a published version exists outside the advisory range. One
 * `npm view` per package name per triage — the cache also answers repeated
 * names without a second registry call. A "*" range means every version is
 * vulnerable: false without a registry call. A failing registry call keeps
 * "unknown".
 */
export async function fillPatchedVersionExists(
  entries: Iterable<readonly [string, AuditDetail]>,
  runner: CommandRunner,
  repoPath: string,
): Promise<void> {
  const cache = new Map<string, true | false | "unknown">();
  for (const [name, detail] of entries) {
    if (detail.vulnerableRange === "*") {
      // Range "*" means every version is vulnerable: no patched version exists, no registry lookup
      detail.patchedVersionExists = false;
      continue;
    }
    if (!detail.vulnerableRange) {
      continue;
    }
    let patched = cache.get(name);
    if (patched === undefined) {
      patched = await checkPatchedVersionExists(runner, repoPath, name, detail.vulnerableRange);
      cache.set(name, patched);
    }
    detail.patchedVersionExists = patched;
  }
}

// ---------------------------------------------------------------------------
// npm outdated
// ---------------------------------------------------------------------------

export interface OutdatedResult {
  count: number;
  /** Outdated package names, sorted. */
  names: string[];
}

/**
 * Parses `npm outdated --json` output: a map of package name to info. Empty
 * output means nothing is outdated (npm prints nothing when all is current).
 */
export function parseOutdated(raw: string): OutdatedResult {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "{}") {
    return { count: 0, names: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { count: 0, names: [] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { count: 0, names: [] };
  }
  const names = Object.keys(parsed).sort(compareStrings);
  return { count: names.length, names };
}

// ---------------------------------------------------------------------------
// test output
// ---------------------------------------------------------------------------

export interface TestCounts {
  passed: number | null;
  failed: number | null;
}

/**
 * Recognizes test totals from the common runners' summary lines (vitest,
 * jest, TAP/#-style, mocha). Returns undefined when nothing is recognized.
 */
export function parseTestOutput(output: string): TestCounts | undefined {
  // vitest: "Tests  2 failed | 10 passed (12)" / "Tests  10 passed (10)"
  const both = /Tests?\s+(\d+)\s+failed\s*\|\s*(\d+)\s+passed/.exec(output);
  if (both !== null) {
    return { failed: toInt(both[1]), passed: toInt(both[2]) };
  }
  const passedOnly = /Tests?\s+(\d+)\s+passed/.exec(output);
  if (passedOnly !== null) {
    return { passed: toInt(passedOnly[1]), failed: 0 };
  }
  // jest: "Tests: 2 failed, 10 passed, 12 total"
  const jest = /Tests:\s*(?:(\d+)\s+failed)?(?:,\s*)?(?:(\d+)\s+passed)?/.exec(output);
  if (jest !== null && (jest[1] !== undefined || jest[2] !== undefined)) {
    return {
      failed: jest[1] !== undefined ? toInt(jest[1]) : 0,
      passed: jest[2] !== undefined ? toInt(jest[2]) : 0,
    };
  }
  // TAP / node --test: "# pass 7" / "# fail 1"
  const tapPass = /#\s+pass\s+(\d+)/.exec(output);
  const tapFail = /#\s+fail(?:ed)?\s+(\d+)/.exec(output);
  if (tapPass !== null || tapFail !== null) {
    return {
      passed: tapPass !== null ? toInt(tapPass[1]) : 0,
      failed: tapFail !== null ? toInt(tapFail[1]) : 0,
    };
  }
  // mocha: "12 passing" / "1 failing"
  const mochaPass = countBefore(output, ["passing"]);
  const mochaFail = countBefore(output, ["failing", "failures"]);
  if (mochaPass !== undefined || mochaFail !== undefined) {
    return {
      passed: mochaPass ?? 0,
      failed: mochaFail ?? 0,
    };
  }
  return undefined;
}

function toInt(text: string): number {
  return Number.parseInt(text, 10);
}

/** Finds a decimal count followed by whitespace and one of the supplied labels. */
function countBefore(output: string, labels: readonly string[]): number | undefined {
  let index = 0;
  while (index < output.length) {
    if (output[index] < "0" || output[index] > "9") {
      index++;
      continue;
    }
    const start = index;
    while (output[index] >= "0" && output[index] <= "9") {
      index++;
    }
    let labelStart = index;
    while (/\s/.test(output[labelStart] ?? "")) {
      labelStart++;
    }
    if (labelStart > index && labels.some((label) => output.startsWith(label, labelStart))) {
      return toInt(output.slice(start, index));
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// failed test name parsing
// ---------------------------------------------------------------------------

const MAX_FAILED_NAMES = 500;

/** TAP comment prefixes that are summary lines, never test headers. */
const TAP_SUMMARY_PREFIXES = ["# tests", "# pass", "# fail", "# ok", "# skip", "# todo"];

/**
 * The assertion text of a TAP "not ok" line ("not ok 12 should work",
 * "not ok 12 - should work"), or undefined when the line is not a numbered
 * failure. parseFailedTestNames and parseFailedTestGroups build their names
 * from this one function, so the two parsers can never drift apart.
 */
function tapFailureAssertion(line: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed.toLowerCase().startsWith("not ok ")) {
    return undefined;
  }
  let rest = trimmed.slice(7); // skip "not ok "
  const numMatch = /^\d+/.exec(rest);
  if (numMatch === null) {
    return undefined;
  }
  rest = rest.slice(numMatch[0].length);
  rest = rest.trimStart();
  if (rest.startsWith("-")) {
    rest = rest.slice(1).trimStart();
  }
  const assertion = rest.trim();
  return assertion === "" ? undefined : assertion;
}

/** The "header > assertion" name one failure gets, exactly as parseFailedTestNames builds it. */
function failedTestName(header: string, assertion: string): string {
  return header !== "" ? `${header} > ${assertion}` : assertion;
}

/**
 * Parses failing test names from TAP output (lines like "not ok 12 should work"),
 * vitest (lines containing "FAIL" followed by the test name), and mocha
 * (lines with failing test names in the failure list).
 * For TAP, each failure is named "<header> > <assertion>" where header is the
 * most recent comment line ("# some test name") that is not a summary line.
 * Returns a sorted list with duplicates kept, capped at MAX_FAILED_NAMES.
 */
export function parseFailedTestNames(output: string): string[] {
  const names: string[] = [];
  const lines = output.split(/\r?\n/);
  let currentHeader = "";
  for (const line of lines) {
    const trimmed = line.trim();
    // Track TAP comment headers, but skip summary lines
    if (trimmed.startsWith("#")) {
      const isSummary = TAP_SUMMARY_PREFIXES.some((p) => trimmed.toLowerCase().startsWith(p.toLowerCase()));
      if (!isSummary) {
        currentHeader = trimmed.slice(1).trim();
      }
      continue;
    }
    // TAP: "not ok 12 should work" or "not ok 12 - should work"
    const lowerTrimmed = trimmed.toLowerCase();
    if (lowerTrimmed.startsWith("not ok ")) {
      const assertion = tapFailureAssertion(line);
      if (assertion !== undefined) {
        names.push(failedTestName(currentHeader, assertion));
      }
      continue;
    }
    // vitest: lines like "FAIL  src/test.ts > should work" or "  × should work"
    let name = "";
    if (line.startsWith("FAIL ")) {
      name = line.slice(5).trimStart();
    } else {
      const trimmedLine = line.trimStart();
      if (trimmedLine.startsWith("×") || trimmedLine.startsWith("✕")) {
        name = trimmedLine.slice(1).trimStart();
      }
    }
    if (name !== "") {
      // For FAIL lines, extract just the test name after the last ' > '
      if (name.startsWith("FAIL ")) {
        name = name.slice(5).trim();
      }
      const lastArrow = name.lastIndexOf(" > ");
      if (lastArrow !== -1) {
        name = name.slice(lastArrow + 3).trim();
      }
      if (name !== "" && !name.startsWith("✓") && !name.startsWith("PASS")) {
        names.push(name);
      }
      continue;
    }
    // mocha: failing test names often appear as "  1) should work"
    const trimmedLine = line.trimStart();
    const parenIdx = trimmedLine.indexOf(")");
    if (parenIdx > 0) {
      const prefix = trimmedLine.slice(0, parenIdx);
      if (/^\d+$/.test(prefix)) {
        const afterParen = trimmedLine.slice(parenIdx + 1);
        if (afterParen.startsWith(" ") || afterParen.startsWith("\t")) {
          const name = afterParen.trimStart();
          if (name !== "") {
            names.push(name);
          }
          continue;
        }
      }
    }
  }
  names.sort((a, b) => a.localeCompare(b));
  return names.length > MAX_FAILED_NAMES ? names.slice(0, MAX_FAILED_NAMES) : names;
}

// ---------------------------------------------------------------------------
// failed test groups
// ---------------------------------------------------------------------------

/**
 * One test file's share of the night's failing tests. The planner turns
 * these groups into one fix job per test file, because a single job for
 * every failing test has a done condition that can never hold (the night of
 * Dec 22 planned "1476 passing and 0 failing" for 34 failures and threw the
 * fix away).
 */
export interface FailedTestGroup {
  /** The test file relative to the repo path, or "" when no test file was found. */
  file: string;
  /** The failing test names in this file, in output order, duplicates kept. */
  names: string[];
  /** At most 3 distinct "actual:" values of the file's failures, each cut to 160 characters. */
  errors: string[];
}

/** How many distinct "actual:" values one group keeps. */
const MAX_GROUP_ERRORS = 3;

/** How many characters one "actual:" value keeps. */
const GROUP_ERROR_CHARS = 160;

/**
 * The characters a stack-trace path token stops at: whitespace, brackets,
 * quotes, comma, semicolon and colon. A token never holds one of them, so a
 * ":line:col" suffix stays outside the token.
 */
const STACK_PATH_BREAK = /[\s()[\]{},:;'"]+/;

/**
 * The path tokens of one stack-trace line, in order: the line split at the
 * characters above, keeping the parts that hold a "/" or a backslash. One
 * split pass over the line and a single quantifier, so the scan cannot
 * backtrack super-linearly.
 */
function stackPathTokens(line: string): string[] {
  return line
    .split(STACK_PATH_BREAK)
    .filter((part) => part.includes("/") || part.includes("\\"));
}

/** The "  ..." line that ends a TAP YAML diagnostic block. */
const TAP_BLOCK_END = /^\s*\.\.\.\s*$/;

/**
 * A YAML block scalar indicator that may follow "actual:" when tape prints a
 * long value: "|", "|-", "|+", ">", ">-", ">+", with an optional explicit
 * indent digit. The value itself sits on the following deeper-indented lines,
 * never on the "actual:" line.
 */
const TAP_BLOCK_SCALAR = /^[|>][+-]?[0-9]*$/;

/** How much whitespace a line starts with, counted in characters. */
function indentWidth(line: string): number {
  return line.length - line.trimStart().length;
}

/**
 * Groups the failing tests of a TAP-style output by the test file they
 * belong to, so the planner can split one impossible "fix every failing
 * test" job into one doable job per test file.
 *
 * Each "not ok" block (the "not ok" line up to its "  ..." line, or up to
 * the next TAP record) is one failure. names uses exactly the same "header >
 * assertion" names parseFailedTestNames gives, duplicates kept, in output
 * order. file is the first path in the block that is under repoPath, not in
 * node_modules, and is a test file (under test/ or tests/, or named
 * *.test.js or *.spec.js), made relative to repoPath; the "at:" line can
 * point at library code, so the stack lines are read too, and a relative
 * path is read against repoPath, the directory the tests ran in. Failures
 * with no test file found go into one group with file "". Groups are sorted
 * by file; errors holds at most 3 distinct "actual:" values per group, each
 * cut to 160 characters. An "actual:" whose value is a YAML block indicator
 * ("|-" and friends, which tape prints for long values) contributes the
 * first non-empty line of that block instead of the indicator itself.
 */
export function parseFailedTestGroups(output: string, repoPath: string): FailedTestGroup[] {
  const repoRoot = path.resolve(repoPath);
  const lines = output.split(/\r?\n/);
  const groups = new Map<string, FailedTestGroup>();
  const rawErrors = new Map<string, string[]>();
  let currentHeader = "";
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    const trimmed = line.trim();
    // Track TAP comment headers, but skip summary lines, as parseFailedTestNames does.
    if (trimmed.startsWith("#")) {
      const isSummary = TAP_SUMMARY_PREFIXES.some((prefix) => trimmed.toLowerCase().startsWith(prefix.toLowerCase()));
      if (!isSummary) {
        currentHeader = trimmed.slice(1).trim();
      }
      index++;
      continue;
    }
    const assertion = tapFailureAssertion(line);
    if (assertion === undefined) {
      index++;
      continue;
    }
    // One failure block: the "not ok" line and everything up to its "  ..."
    // terminator, or up to the next TAP record, so the at: and stack:
    // lines belong to the failure they explain.
    const block: string[] = [line];
    index++;
    while (index < lines.length) {
      const next = lines[index];
      if (TAP_BLOCK_END.test(next)) {
        block.push(next);
        index++;
        break;
      }
      if (startsTapRecord(next)) {
        break;
      }
      block.push(next);
      index++;
    }
    const file = testFileInBlock(block, repoRoot) ?? "";
    let group = groups.get(file);
    if (group === undefined) {
      group = { file, names: [], errors: [] };
      groups.set(file, group);
      rawErrors.set(file, []);
    }
    group.names.push(failedTestName(currentHeader, assertion));
    for (let lineIndex = 0; lineIndex < block.length; lineIndex++) {
      // Plain string match for the "actual:" record: a line that does not
      // start with "actual:" is ignored, as is an empty value.
      const actualLine = block[lineIndex].trimStart();
      if (!actualLine.startsWith("actual:")) continue;
      const value = actualLine.slice("actual:".length).trim();
      if (value === "") continue;
      if (!TAP_BLOCK_SCALAR.test(value)) {
        rawErrors.get(file)?.push(value);
        continue;
      }
      // Tape prints a long value as a YAML block ("actual: |-"): the value
      // is on the following deeper-indented lines. Keep the first non-empty
      // one; an empty block holds no error.
      const actualIndent = indentWidth(block[lineIndex]);
      for (let content = lineIndex + 1; content < block.length; content++) {
        const contentLine = block[content];
        if (contentLine.trim() === "") continue;
        if (indentWidth(contentLine) > actualIndent) {
          rawErrors.get(file)?.push(contentLine.trim());
        }
        break;
      }
    }
  }
  const result: FailedTestGroup[] = [];
  for (const group of groups.values()) {
    group.errors = distinctGroupErrors(rawErrors.get(group.file) ?? []);
    result.push(group);
  }
  result.sort((a, b) => compareStrings(a.file, b.file));
  return result;
}

/** True when a line starts a new TAP record: a test result, a comment or a plan line. */
function startsTapRecord(line: string): boolean {
  const trimmed = line.trim();
  const lower = trimmed.toLowerCase();
  return (
    lower.startsWith("ok ") ||
    lower.startsWith("not ok ") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("TAP version") ||
    /^1\.\./.test(trimmed)
  );
}

/**
 * The first test file of a failure block, relative to repoRoot: the first
 * path token of the block that is under repoRoot, not in node_modules, and
 * is a test file. Returns undefined when the block names no test file.
 */
function testFileInBlock(block: readonly string[], repoRoot: string): string | undefined {
  for (const line of block) {
    for (const token of stackPathTokens(line)) {
      const file = testFileFromToken(token, repoRoot);
      if (file !== undefined) {
        return file;
      }
    }
  }
  return undefined;
}

/** One stack-trace token as a repo-relative test file, or undefined when it is not one. */
function testFileFromToken(token: string, repoRoot: string): string | undefined {
  const resolved = path.isAbsolute(token) ? path.normalize(token) : path.resolve(repoRoot, token);
  const relative = path.relative(repoRoot, resolved);
  if (relative === "" || relative.startsWith("..")) {
    return undefined;
  }
  const segments = relative.split(/[\\/]/);
  if (segments.includes("node_modules")) {
    return undefined;
  }
  return isTestFilePath(relative) ? relative : undefined;
}

/**
 * True when a repo-relative path is a test file: under a test/ or tests/
 * directory, or named *.test.js or *.spec.js. The failing-test groups and the
 * lcov gap parser both use it, so a test file never gets a coverage job.
 */
function isTestFilePath(relative: string): boolean {
  const segments = relative.split(/[\\/]/);
  const inTestDir = segments[0] === "test" || segments[0] === "tests";
  const base = segments[segments.length - 1];
  const namedAsTest = base.endsWith(".test.js") || base.endsWith(".spec.js");
  return inTestDir || namedAsTest;
}

/** At most MAX_GROUP_ERRORS distinct values, each cut to GROUP_ERROR_CHARS characters. */
function distinctGroupErrors(values: readonly string[]): string[] {
  const distinct: string[] = [];
  for (const value of values) {
    if (!distinct.includes(value)) {
      distinct.push(value);
    }
    if (distinct.length >= MAX_GROUP_ERRORS) {
      break;
    }
  }
  return distinct.map((value) => value.slice(0, GROUP_ERROR_CHARS));
}

// ---------------------------------------------------------------------------
// coverage gaps
// ---------------------------------------------------------------------------

/**
 * One patient file's uncovered lines, as lcov lists them. `total` counts
 * every DA line of the file, covered or not, so the planner can tell a file
 * with a few gaps from one the report never measured.
 */
export interface CoverageGap {
  /** The file relative to the patient checkout. */
  file: string;
  /** The uncovered line numbers, ascending, each listed once. */
  lines: number[];
  /** The number of DA lines the report carries for the file. */
  total: number;
}

/** A DA record: a line number and its hit count, both non-negative integers. */
const LCOV_DA = /^DA:(\d+),(\d+)/;

/**
 * Parses an lcov report into the patient files that carry uncovered lines.
 *
 * Each SF: opens a record whose DA: lines carry "line,count"; end_of_record
 * closes it. A file's `lines` are the DA lines whose count is 0, ascending
 * and de-duplicated; `total` counts every well-formed DA line of the file.
 * Records skipped: files with no uncovered line, SF paths that resolve
 * outside repoPath, anything under node_modules, and test files (the same
 * definition the failing-test groups use). Two records for one file merge:
 * the uncovered lines union, the totals add. Sorted by file, so the same
 * report always gives the same list.
 */
export function parseLcovGaps(report: string, repoPath: string): CoverageGap[] {
  const repoRoot = path.resolve(repoPath);
  const gaps = new Map<string, CoverageGap>();
  let file: string | undefined;
  let lines: number[] = [];
  let total = 0;

  const flush = (): void => {
    if (file === undefined) {
      return;
    }
    const relative = lcovRelativeFile(file, repoRoot);
    if (relative !== undefined && lines.length > 0) {
      const gap = gaps.get(relative);
      if (gap === undefined) {
        gaps.set(relative, { file: relative, lines: [...lines].sort((a, b) => a - b), total });
      } else {
        for (const line of lines) {
          if (!gap.lines.includes(line)) {
            gap.lines.push(line);
          }
        }
        gap.lines.sort((a, b) => a - b);
        gap.total += total;
      }
    }
    file = undefined;
    lines = [];
    total = 0;
  };

  for (const raw of report.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("SF:")) {
      // A new record: close the previous one, whatever it was.
      flush();
      const source = line.slice(3).trim();
      file = source === "" ? undefined : source;
    } else if (line.startsWith("DA:")) {
      if (file === undefined) {
        continue;
      }
      const match = LCOV_DA.exec(line);
      if (match === null) {
        continue;
      }
      total += 1;
      if (Number(match[2]) === 0) {
        lines.push(Number(match[1]));
      }
    } else if (line === "end_of_record") {
      flush();
    }
  }
  flush();

  const result = [...gaps.values()];
  result.sort((a, b) => compareStrings(a.file, b.file));
  return result;
}

/**
 * The SF path as a repo-relative path, or undefined when the record names no
 * file, sits outside the patient checkout, lives in node_modules, or is a
 * test file: only the patient's own library code gets coverage jobs.
 */
function lcovRelativeFile(sf: string, repoRoot: string): string | undefined {
  if (sf === "") {
    return undefined;
  }
  const resolved = path.isAbsolute(sf) ? path.normalize(sf) : path.resolve(repoRoot, sf);
  const relative = path.relative(repoRoot, resolved);
  if (relative === "" || relative.startsWith("..")) {
    return undefined;
  }
  const segments = relative.split(/[\\/]/);
  if (segments.includes("node_modules")) {
    return undefined;
  }
  if (isTestFilePath(relative)) {
    return undefined;
  }
  return relative;
}

/** The lcov report the tests step reads after the test run, under the checkout. */
const LCOV_REPORT = ["coverage", "lcov.info"] as const;

/**
 * Deletes a stale coverage/lcov.info before the test run: a report from a
 * previous run would name gaps that are gone, and the planner would plan
 * jobs for lines that are already covered. A removal that fails (a directory
 * in the way, ...) leaves the file to the read below, which decides.
 */
async function removeLcovReport(repoPath: string): Promise<void> {
  try {
    await fs.rm(path.join(repoPath, ...LCOV_REPORT), { force: true });
  } catch {
    // Nothing to do: readCoverageGaps reads whatever remains.
  }
}

/**
 * The coverage gaps of the fresh lcov report, or undefined when the file is
 * missing or cannot be read: the tests result then carries no coverageGaps.
 */
async function readCoverageGaps(repoPath: string): Promise<CoverageGap[] | undefined> {
  try {
    const report = await fs.readFile(path.join(repoPath, ...LCOV_REPORT), "utf8");
    return parseLcovGaps(report, repoPath);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// SonarQube Cloud
// ---------------------------------------------------------------------------

export interface SonarMetrics {
  bugs: number | null;
  vulnerabilities: number | null;
  codeSmells: number | null;
  securityHotspots: number | null;
  coverage: number | null;
}

/** One SonarQube issue (code smell, bug, or vulnerability). */
export interface SonarIssue {
  /** The issue type: CODE_SMELL, BUG, or VULNERABILITY. */
  type: "CODE_SMELL" | "BUG" | "VULNERABILITY";
  /** The rule key, e.g. "typescript:S1234". */
  rule: string;
  /** The issue severity: INFO, MINOR, MAJOR, CRITICAL, BLOCKER. */
  severity: string;
  /** The file path relative to the project root (component with project key prefix removed). */
  filePath: string;
  /** The line number in the file, if available. */
  line: number | null;
  /** The issue message/description. */
  message: string;
}

export type SonarResult =
  | { status: "ok"; metrics: SonarMetrics; issues: readonly SonarIssue[] }
  | { status: "missing_config"; missing: string[] }
  | { status: "error"; error: string };

const SONAR_METRIC_KEYS: readonly string[] = [
  "bugs",
  "vulnerabilities",
  "code_smells",
  "security_hotspots",
  "coverage",
];

const SONAR_METRIC_FIELD: Record<string, keyof SonarMetrics> = {
  bugs: "bugs",
  vulnerabilities: "vulnerabilities",
  code_smells: "codeSmells",
  security_hotspots: "securityHotspots",
  coverage: "coverage",
};

const SONAR_ENV_VARS: readonly string[] = ["SONAR_TOKEN", "SONAR_ORGANIZATION", "SONAR_PROJECT_KEY_PATIENT"];

export interface FetchSonarOptions {
  fetchImpl?: typeof fetch;
  /** SonarQube Cloud by default. */
  baseUrl?: string;
}

/**
 * Reads the patient project's measures from the SonarQube Cloud web API.
 * Credentials and the project key come from the environment (never
 * hardcoded); missing ones are a missing value in the vitals, not a failure.
 */
export async function fetchSonarMetrics(
  env: NodeJS.ProcessEnv = process.env,
  options: FetchSonarOptions = {},
): Promise<SonarResult> {
  const missing = SONAR_ENV_VARS.filter((name) => env[name]?.trim() === undefined || env[name]?.trim() === "");
  if (missing.length > 0) {
    return { status: "missing_config", missing };
  }

  const configuredBaseUrl = options.baseUrl ?? "https://sonarcloud.io";
  let baseUrlEnd = configuredBaseUrl.length;
  while (baseUrlEnd > 0 && configuredBaseUrl[baseUrlEnd - 1] === "/") {
    baseUrlEnd--;
  }
  const baseUrl = configuredBaseUrl.slice(0, baseUrlEnd);
  const url =
    `${baseUrl}/api/measures/component` +
    `?component=${encodeURIComponent(env.SONAR_PROJECT_KEY_PATIENT!.trim())}` +
    `&metricKeys=${SONAR_METRIC_KEYS.join(",")}` +
    `&organization=${encodeURIComponent(env.SONAR_ORGANIZATION!.trim())}`;

  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      headers: { Authorization: `Bearer ${env.SONAR_TOKEN!.trim()}` },
    });
  } catch (err) {
    return { status: "error", error: describe(err) };
  }
  if (!response.ok) {
    return { status: "error", error: `SonarQube measures request failed with HTTP ${response.status}` };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    return { status: "error", error: `SonarQube response was not JSON: ${describe(err)}` };
  }
  const measures = (body as { component?: { measures?: unknown } } | null)?.component?.measures;
  if (!Array.isArray(measures)) {
    return { status: "error", error: "SonarQube response had no component.measures array" };
  }
  const metrics: SonarMetrics = {
    bugs: null,
    vulnerabilities: null,
    codeSmells: null,
    securityHotspots: null,
    coverage: null,
  };
  for (const entry of measures) {
    if (typeof entry !== "object" || entry === null) {
      continue;
    }
    const { metric, value } = entry as { metric?: unknown; value?: unknown };
    const field = typeof metric === "string" ? SONAR_METRIC_FIELD[metric] : undefined;
    if (field === undefined || typeof value !== "string" || value.trim() === "") {
      continue;
    }
    const number = Number(value);
    if (Number.isFinite(number)) {
      metrics[field] = number;
    }
  }
  return { status: "ok", metrics, issues: [] };
}

/**
 * Fetches open SonarQube issues (code smells, bugs, vulnerabilities) for the patient project.
 * Uses the same authentication and base URL as fetchSonarMetrics.
 * A failed or malformed fetch returns an empty issue list and records a triage.sonar_issues_failed event.
 * Never logs the token.
 */
export async function fetchSonarIssues(
  env: NodeJS.ProcessEnv = process.env,
  options: FetchSonarOptions = {},
  logger?: JsonlLogger,
): Promise<readonly SonarIssue[]> {
  const missing = SONAR_ENV_VARS.filter((name) => env[name]?.trim() === undefined || env[name]?.trim() === "");
  if (missing.length > 0) {
    await logger?.log({ agent: "triage", event: "triage.sonar_issues_failed", job: TRIAGE_JOB, detail: { reason: `missing config: ${missing.join(", ")}` } });
    return [];
  }

  const configuredBaseUrl = options.baseUrl ?? "https://sonarcloud.io";
  let baseUrlEnd = configuredBaseUrl.length;
  while (baseUrlEnd > 0 && configuredBaseUrl[baseUrlEnd - 1] === "/") {
    baseUrlEnd--;
  }
  const baseUrl = configuredBaseUrl.slice(0, baseUrlEnd);
  const projectKey = env.SONAR_PROJECT_KEY_PATIENT!.trim();
  const url =
    `${baseUrl}/api/issues/search` +
    `?componentKeys=${encodeURIComponent(projectKey)}` +
    `&resolved=false` +
    `&types=CODE_SMELL,BUG,VULNERABILITY` +
    `&ps=100` +
    `&organization=${encodeURIComponent(env.SONAR_ORGANIZATION!.trim())}`;

  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(url, {
      headers: { Authorization: `Bearer ${env.SONAR_TOKEN!.trim()}` },
    });
  } catch (err) {
    await logger?.log({ agent: "triage", event: "triage.sonar_issues_failed", job: TRIAGE_JOB, detail: { reason: describe(err) } });
    return [];
  }
  if (!response.ok) {
    await logger?.log({ agent: "triage", event: "triage.sonar_issues_failed", job: TRIAGE_JOB, detail: { reason: `HTTP ${response.status}` } });
    return [];
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    await logger?.log({ agent: "triage", event: "triage.sonar_issues_failed", job: TRIAGE_JOB, detail: { reason: `not JSON: ${describe(err)}` } });
    return [];
  }
  const issues = (body as { issues?: unknown } | null)?.issues;
  if (!Array.isArray(issues)) {
    await logger?.log({ agent: "triage", event: "triage.sonar_issues_failed", job: TRIAGE_JOB, detail: { reason: "no issues array" } });
    return [];
  }
  const projectPrefix = `${projectKey}:`;
  const result: SonarIssue[] = [];
  for (const issue of issues) {
    if (typeof issue !== "object" || issue === null) continue;
    const i = issue as Record<string, unknown>;
    const type = i.type;
    const rule = i.rule;
    const severity = i.severity;
    const component = i.component;
    const line = i.line;
    const message = i.message;
    if (typeof type !== "string" || typeof rule !== "string" || typeof severity !== "string" || typeof component !== "string" || typeof message !== "string") {
      continue;
    }
    if (type !== "CODE_SMELL" && type !== "BUG" && type !== "VULNERABILITY") continue;
    let filePath = component;
    if (filePath.startsWith(projectPrefix)) {
      filePath = filePath.slice(projectPrefix.length);
    }
    const lineNumber = typeof line === "number" && Number.isFinite(line) ? line : null;
    result.push({ type, rule, severity, filePath, line: lineNumber, message });
    if (result.length >= 100) break;
  }
  return result;
}

// ---------------------------------------------------------------------------
// vitals
// ---------------------------------------------------------------------------

export interface InstallResult {
  command: string;
  exitCode: number | null;
  ok: boolean;
}

export interface VitalsBuildResult {
  /** The command that ran, or null when no build could be run. */
  command: string | null;
  exitCode: number | null;
  ok: boolean;
  /** Why no build ran, or that the step was skipped. */
  note?: string;
  /** Last OUTPUT_TAIL_CHARS of combined output. */
  outputTail?: string;
}

export interface VitalsTestResult {
  command: string;
  exitCode: number | null;
  passed: number | null;
  failed: number | null;
  /** True when the counts were parsed from the output; false means the exit status decided. */
  parsed: boolean;
  /**
   * The wall time of the test command in whole seconds, rounded up, measured
   * with the injected clock. Absent when the checkpoint record predates the
   * measurement: the planner then treats the duration as unknown.
   */
  durationSeconds?: number;
  /** Names of failing tests, capped at 500, when parsable from output. */
  failedNames?: string[];
  /** The failing tests grouped by test file, for per-file test jobs. */
  failedGroups?: FailedTestGroup[];
  /**
   * The uncovered lines per file, from the lcov report the test run left
   * behind. Absent when there was no report to read: only a fresh
   * coverage/lcov.info of this run fills it.
   */
  coverageGaps?: CoverageGap[];
}

export interface PatientVitals {
  patient: { repoUrl: string; branch: string; repoPath: string };
  install: InstallResult;
  build: VitalsBuildResult;
  tests: VitalsTestResult;
  audit: AuditResult;
  outdated: OutdatedResult;
  sonar: SonarResult;
  recordedAt: string;
}

export interface BuildVitalsOptions {
  /** Checkout of the patient inside workspace/target. */
  repoPath: string;
  /** Defaults to loadConfig(env ?? process.env). */
  config?: LazarusConfig;
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  /** Injected command runner; defaults to runCommand (spawn, no shell). */
  runner?: CommandRunner;
  /** Environment for the config and the SonarQube variables. Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  sonar?: FetchSonarOptions;
  now?: () => Date;
}

/**
 * Admits the patient: runs every triage step (skipping the ones already done
 * in the checkpoint store), logs each step, and returns the vitals.
 */
export async function buildVitals(options: BuildVitalsOptions): Promise<PatientVitals> {
  const runner = options.runner ?? runCommand;
  const config = options.config ?? loadConfig(options.env ?? process.env);
  const now = options.now ?? (() => new Date());
  const repoPath = path.resolve(options.repoPath);

  const records = new Map<string, CheckpointRecord>();
  if (options.checkpoints !== undefined) {
    for (const record of await options.checkpoints.load()) {
      records.set(`${record.jobId}:${record.step}`, record);
    }
  }

  const install = await step("install", options, records, async () => {
    const hasLockfile = await fileExists(path.join(repoPath, "package-lock.json"));
    const installCommand = patientInstallCommand(options.env ?? process.env, hasLockfile);
    const outcome = await runner(installCommand.file, installCommand.args, repoPath);
    const result: InstallResult = {
      command: installCommand.command,
      exitCode: outcome.exitCode,
      ok: outcome.exitCode === 0,
    };
    return result;
  });

  const build = await step("build", options, records, async () => {
    const chosen = await chooseBuildScript(repoPath);
    if (chosen.name === null) {
      // No build script: the step is skipped, never a fallback to another script.
      const result: VitalsBuildResult = { command: null, exitCode: null, ok: true, note: chosen.note };
      return result;
    }
    const outcome = await runner("npm", ["run", chosen.name], repoPath);
    const result: VitalsBuildResult = {
      command: `npm run ${chosen.name}`,
      exitCode: outcome.exitCode,
      ok: outcome.exitCode === 0,
      ...(chosen.note !== undefined ? { note: chosen.note } : {}),
      outputTail: tail(`${outcome.stdout}\n${outcome.stderr}`),
    };
    return result;
  });

  const testCommand = patientTestCommand(options.env ?? process.env);
  const tests = await step("tests", options, records, async () => {
    // A stale lcov.info from a previous run would report gaps that are gone:
    // delete it before the test run so only the fresh report counts.
    await removeLcovReport(repoPath);
    const startedAt = now().getTime();
    const outcome = await runner(testCommand.file, testCommand.args, repoPath);
    // The wall time of the test command alone, rounded up to whole seconds:
    // the planner uses it to tell a suite it can run whole from a slow one.
    const durationSeconds = Math.ceil((now().getTime() - startedAt) / 1000);
    const output = `${outcome.stdout}\n${outcome.stderr}`;
    const counts = parseTestOutput(output);
    const failedNames = parseFailedTestNames(output);
    const failedGroups = parseFailedTestGroups(output, repoPath);
    const coverageGaps = await readCoverageGaps(repoPath);
    const result: VitalsTestResult =
      counts !== undefined
        ? {
            command: testCommand.command,
            exitCode: outcome.exitCode,
            passed: counts.passed,
            failed: counts.failed,
            parsed: true,
            durationSeconds,
            failedNames,
            failedGroups,
            ...(coverageGaps !== undefined ? { coverageGaps } : {}),
          }
        : {
            // The output was unparseable: the exit status decides, one failure at least.
            command: testCommand.command,
            exitCode: outcome.exitCode,
            passed: null,
            failed: outcome.exitCode === 0 ? 0 : 1,
            parsed: false,
            durationSeconds,
            failedNames,
            failedGroups,
            ...(coverageGaps !== undefined ? { coverageGaps } : {}),
          };
    return result;
  });

  const audit = await step("audit", options, records, async () => {
    const outcome = await runner("npm", ["audit", "--json"], repoPath);
    const parsed = parseAudit(outcome.stdout);
    let packageJson: unknown;
    try {
      const raw = await fs.readFile(path.join(repoPath, "package.json"), "utf8");
      packageJson = JSON.parse(raw);
    } catch {
      packageJson = undefined;
    }
    const withDowngrades = markAuditDowngrades(parsed, packageJson);
    // Compute directParentsAreDev for each detail
    if (withDowngrades.details && isPlainObject(packageJson)) {
      const pkg = packageJson as Record<string, unknown>;
      const depMaps = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
        .map((k) => pkg[k])
        .filter(isPlainObject) as Record<string, string>[];
      const devDepMap = (pkg.devDependencies as Record<string, string> | undefined) ?? {};
      for (const [, detail] of Object.entries(withDowngrades.details)) {
        const allDev = detail.directParents.length > 0 && detail.directParents.every((parent) => Object.prototype.hasOwnProperty.call(devDepMap, parent));
        detail.directParentsAreDev = allDev;
      }
    }
    // Check for a patched version for every package with its own advisory,
    // whatever fixAvailable says: a downgrade fix or a true fix does not prove
    // a published version exists outside the advisory range. One npm view per
    // package name per triage; "*" needs no registry call.
    if (withDowngrades.details) {
      await fillPatchedVersionExists(Object.entries(withDowngrades.details), runner, repoPath);
    }
    return withDowngrades;
  });

  const outdated = await step("outdated", options, records, async () => {
    const outcome = await runner("npm", ["outdated", "--json"], repoPath);
    return parseOutdated(outcome.stdout);
  });

  const sonar = await step("sonar", options, records, async () => {
    const metricsResult = await fetchSonarMetrics(options.env ?? process.env, options.sonar);
    if (metricsResult.status === "ok") {
      const issues = await fetchSonarIssues(options.env ?? process.env, options.sonar, options.logger);
      return { ...metricsResult, issues };
    }
    return metricsResult;
  });

  const vitals: PatientVitals = {
    patient: { repoUrl: config.targetRepoUrl, branch: config.targetBranch, repoPath },
    install,
    build,
    tests,
    audit,
    outdated,
    sonar,
    recordedAt: now().toISOString(),
  };
  await options.logger?.log({ agent: "triage", event: "triage.vitals", job: TRIAGE_JOB, detail: vitals });
  return vitals;
}

/** The build script to run: npm run build, or a skip note when the patient has none. */
export interface BuildScript {
  name: string | null;
  note?: string;
}

export async function chooseBuildScript(repoPath: string): Promise<BuildScript> {
  let raw: string;
  try {
    raw = await fs.readFile(path.join(repoPath, "package.json"), "utf8");
  } catch (err) {
    return { name: null, note: `no readable package.json (${describe(err)})` };
  }
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch (err) {
    return { name: null, note: `package.json is not valid JSON (${describe(err)})` };
  }
  const scripts = (pkg as { scripts?: unknown } | null)?.scripts;
  if (!isPlainObject(scripts)) {
    return { name: null, note: "package.json has no scripts" };
  }
  if (typeof scripts.build === "string" && scripts.build.trim() !== "") {
    return { name: "build" };
  }
  // No build script: the build step is skipped, never a fallback to another script.
  return { name: null, note: "no build script; build skipped" };
}

/**
 * One triage step: skip it when the checkpoint says it finished (reusing its
 * recorded result), otherwise mark it running, run it, and mark it done with
 * its result. An unexpected error marks the step failed and rethrows, so a
 * restart resumes at this step.
 */
async function step<T>(
  name: TriageStep,
  options: BuildVitalsOptions,
  records: Map<string, CheckpointRecord>,
  run: () => Promise<T>,
): Promise<T> {
  const previous = records.get(`${TRIAGE_JOB}:${name}`);
  if (previous?.status === "done" && previous.detail !== undefined) {
    await options.logger?.log({
      agent: "triage",
      event: "triage.step.skipped",
      job: TRIAGE_JOB,
      detail: { step: name },
    });
    return previous.detail as T;
  }
  await options.logger?.log({
    agent: "triage",
    event: "triage.step.started",
    job: TRIAGE_JOB,
    detail: { step: name },
  });
  try {
    await options.checkpoints?.markStep(TRIAGE_JOB, name, "running");
    const result = await run();
    await options.checkpoints?.markStep(TRIAGE_JOB, name, "done", undefined, result);
    await options.logger?.log({
      agent: "triage",
      event: "triage.step.finished",
      job: TRIAGE_JOB,
      detail: { step: name },
    });
    return result;
  } catch (err) {
    const error = describe(err);
    await options.checkpoints?.markStep(TRIAGE_JOB, name, "failed", undefined, { error });
    await options.logger?.log({
      agent: "triage",
      event: "triage.step.failed",
      job: TRIAGE_JOB,
      detail: { step: name, error },
    });
    throw err;
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

function tail(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.length <= OUTPUT_TAIL_CHARS ? trimmed : `…${trimmed.slice(-OUTPUT_TAIL_CHARS)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
