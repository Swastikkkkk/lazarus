import type { OmegaAgent, RunOutput } from "@future-agi/omega-sdk";
import type { CheckpointStore } from "../state/checkpoint-store.js";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import type { PatientVitals, VitalsTestResult, AuditDetail } from "./triage.js";

/**
 * The Planner turns a vitals record from Triage into an ordered list of fix
 * jobs for the patient. It is a pure rule engine: no model call, no clock, no
 * randomness, so the same vitals always give the same plan.
 *
 * The plan follows one fixed rule order (docs/PLAN.md: "a fixed rule order as
 * fallback"): the treatment concerns in the order build, tests, security,
 * deps, smells, bugs, and inside each concern the safest jobs first — a job
 * that changes a dependency version (or the install that resolves them)
 * before a job that changes code that depends on it. One concern per job, one
 * package per security/deps job: two advisories against different packages
 * are never merged into one job.
 *
 * Sonar findings (code smells, hotspots, vulnerabilities, reliability bugs)
 * all ride under the `smells` concern; the `bugs` concern is reserved for
 * open issues from the patient's tracker, when the caller hands any in.
 */

/** The concern a job treats. One job carries exactly one. */
export type Concern = "build" | "tests" | "security" | "deps" | "smells" | "bugs";

/** The fixed treatment order, safest concern first. */
export const CONCERN_ORDER: readonly Concern[] = ["build", "tests", "security", "deps", "smells", "bugs"];

/** The plan never carries more jobs than this; the rest are counted, not lost silently. */
export const PLAN_JOB_CAP = 60;

export const PLANNER_JOB = "planner";

/** The one checkpoint step of the planner. */
export const PLANNER_STEP = "plan";

/** One fix job for the Surgeon (Tirion) to carry out on its own branch. */
export interface Job {
  /** "J01", "J02", ... — stable for the same vitals. */
  id: string;
  concern: Concern;
  /** A short imperative sentence about this one concern. */
  title: string;
  /** A concrete check a Verifier can run, e.g. "npm run build exits 0". */
  doneCondition: string;
  branch: string;
  /** The exact text to send to `tirion --prompt` for this job. */
  tirionPrompt: string;
}

/** One open issue on the patient's tracker, when the caller has any. */
export interface OpenIssue {
  /** The issue number on the patient repo. */
  number: number;
  /** The issue title, reused in the job title. */
  title?: string;
  /** What the issue says, copied into the Surgeon's prompt. */
  summary?: string;
}

/** The planned treatment: the jobs, and how much did not fit under the cap. */
export interface Plan {
  jobs: Job[];
  /** How many findings produced a candidate job before the cap. */
  totalFindings: number;
  /** Findings left without a job because of the cap. */
  droppedCount: number;
  /** Security advisories with no safe automated fix (critical/high only). */
  noSafeFix: NoSafeFixEntry[];
}

/** A security advisory that the planner could not produce a safe fix job for. */
export interface NoSafeFixEntry {
  /** The vulnerable package name. */
  name: string;
  /** The advisory severity. */
  severity: "critical" | "high";
  /** Plain reason why no safe fix job was planned. */
  reason: string;
}

/**
 * The deterministic planner: vitals in, the same plan out, every time.
 * Open issues (if any are given) become the trailing bug-fix jobs.
 */
export function planJobs(vitals: PatientVitals, openIssues: readonly OpenIssue[] = []): Plan {
  const seeds: JobSeed[] = [];

  // build — the install resolves the dependency tree, so it is repaired
  // before any build code changes (safest first).
  if (!vitals.install.ok) {
    seeds.push({
      concern: "build",
      title: `Make ${vitals.install.command} exit 0`,
      doneCondition: `${vitals.install.command} exits 0`,
    });
  }
  if (!vitals.build.ok) {
    const command = vitals.build.command ?? "npm run build";
    seeds.push({ concern: "build", title: `Make ${command} exit 0`, doneCondition: `${command} exits 0` });
  }

  // tests — a red suite is diagnosed before anything else is touched further
  // down the plan.
  if (vitals.tests.failed !== 0 || vitals.tests.exitCode !== 0) {
    seeds.push(testsSeed(vitals.tests));
  }

  // security — one job per package carrying npm audit advisories, sorted.
  // Group transitive packages that share the same fixAvailable { name, version } into one job.
  const securityPackages = [...vitals.audit.packages].sort(compareStrings);
  const fixGroups = new Map<string, string[]>(); // key: "name@version", value: package names
  const soloPackages: string[] = []; // packages without a shareable fix
  const noSafeFix: NoSafeFixEntry[] = [];

  // Helper to get severity of a package
  const getSeverity = (name: string): "critical" | "high" | "moderate" | "low" | "info" => {
    // We don't have severity in details, so infer from counts or default to moderate
    // For now, check if there are critical/high counts
    if (vitals.audit.counts.critical > 0) return "critical";
    if (vitals.audit.counts.high > 0) return "high";
    if (vitals.audit.counts.moderate > 0) return "moderate";
    if (vitals.audit.counts.low > 0) return "low";
    return "info";
  };

  // Helper to check if all directParents are devDependencies
  // This is a best-effort check; we'd need package.json for accuracy.
  const allDirectParentsAreDev = (detail: { directParents?: string[] }): boolean => {
    if (!detail.directParents || detail.directParents.length === 0) return false;
    // Without package.json, we can't reliably determine this.
    // For now, return false (conservative: assume runtime).
    // In a full implementation, triage would annotate this.
    return false;
  };

  for (const name of securityPackages) {
    const detail = vitals.audit.details?.[name];
    const severity = getSeverity(name);
    const isCriticalOrHigh = severity === "critical" || severity === "high";

    if (detail && !detail.isDirect && detail.fixAvailable && typeof detail.fixAvailable === "object") {
      const key = `${detail.fixAvailable.name}@${detail.fixAvailable.version}`;
      const existing = fixGroups.get(key);
      if (existing !== undefined) {
        existing.push(name);
      } else {
        fixGroups.set(key, [name]);
      }
    } else {
      soloPackages.push(name);
    }
  }

  // Emit grouped jobs first (they come before solo packages to keep the fix upgrade early)
  for (const [key, packages] of fixGroups) {
    const [fixName, fixVersion] = key.split("@");
    const firstPkg = packages[0];
    const listed = packages.slice(0, 5).join(", ");
    const more = packages.length > 5 ? ` and ${packages.length - 5} more` : "";
    // Check if any package in this group has a downgrade fix
    const isDowngrade = packages.some(
      (pkgName) => vitals.audit.details?.[pkgName]?.fixAvailable &&
        typeof vitals.audit.details[pkgName].fixAvailable === "object" &&
        vitals.audit.details[pkgName].fixAvailable.isDowngrade === true
    );
    
    const firstDetail = vitals.audit.details?.[firstPkg];
    const severity = firstDetail ? getSeverity(firstPkg) : "moderate";
    const isCriticalOrHigh = severity === "critical" || severity === "high";

    if (isDowngrade) {
      if (isCriticalOrHigh) {
        // Case b: Only fix is a downgrade -> plan overrides job
        const directParents = firstDetail?.directParents ?? [];
        const parentList = directParents.length > 0 ? directParents.join(", ") : "unknown parent";
        const vulnList = packages.join(", ");
        const title = `Clear the advisories reached through ${parentList} without downgrading it: add an npm overrides entry that moves ${vulnList} to a maintained version outside the advisory range, or replace ${parentList} if only a script the night's tests do not run uses it`;
        const doneCondition = `npm audit reports no critical or high advisory for ${packages.join(", ")}`;
        const promptLines = [
          `This job covers: ${packages.join(", ")}`,
          `Direct parents: ${parentList}`,
          `npm audit suggests ${fixVersion} (an older major), so do not downgrade ${fixName}.`,
          "Add an npm overrides entry in package.json to pin the vulnerable transitive dependencies to versions outside the advisory range.",
          "If a direct parent is only used by a script the night's tests do not run, consider replacing that parent instead.",
          VERSION_LOOKUP_BUDGET,
        ];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      } else {
        // Moderate/low with downgrade: keep today's behavior (grouped job with warning)
        const title = `Upgrade ${fixName} in package.json to the newest version that clears ${listed}${more} (npm audit suggests ${fixVersion}, an older major, so do not downgrade)`;
        const doneCondition = `npm audit reports no advisories for ${firstPkg}`;
        const promptLines: string[] = [];
        if (packages.length > 1) {
          promptLines.push(`This job also clears advisories for: ${packages.slice(1).join(", ")}`);
        }
        promptLines.push(VERSION_LOOKUP_BUDGET);
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      }
    } else {
      // Normal upgrade fix
      const title = `Upgrade ${fixName} to ${fixVersion} in package.json, which clears ${listed}${more}`;
      const doneCondition = `npm audit reports no advisories for ${firstPkg}`;
      const promptLines: string[] = [];
      promptLines.push(
        `Set ${fixName} to ${fixVersion} in package.json exactly as npm audit suggests, install once, then check the done condition. Do not look up other versions with npm view unless that install fails.`,
      );
      if (packages.length > 1) {
        promptLines.push(
          "npm audit expects the other listed packages to clear with this upgrade. Do not chase them one by one; the job is done when the done condition holds.",
        );
      }
      seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
    }
  }

  // Emit solo packages (direct deps, no fixAvailable, or fixAvailable not an object)
  for (const name of soloPackages) {
    const detail = vitals.audit.details?.[name];
    const severity = getSeverity(name);
    const isCriticalOrHigh = severity === "critical" || severity === "high";

    if (!detail) {
      // No details available (legacy format or missing): use original default.
      const title = `Upgrade ${name} to clear its npm audit advisories`;
      seeds.push({
        concern: "security",
        title,
        doneCondition: `npm audit reports no advisories for ${name}`,
        promptNote: VERSION_LOOKUP_BUDGET,
      });
      continue;
    }

    if (detail.isDirect) {
      // Direct dependency: upgrade it
      const title = `Upgrade ${name} to clear its npm audit advisories`;
      seeds.push({
        concern: "security",
        title,
        doneCondition: `npm audit reports no advisories for ${name}`,
        promptNote: VERSION_LOOKUP_BUDGET,
      });
      continue;
    }

    // Transitive dependency
    const fix = detail.fixAvailable;
    const directParents = detail.directParents ?? [];
    const parentList = directParents.length > 0 ? directParents.join(", ") : "unknown parent";
    const patchedExists = detail.patchedVersionExists;

    if (fix && typeof fix === "object") {
      // This shouldn't happen since we grouped them, but fallback.
      const fixName = fix.name;
      const fixVersion = fix.version;
      const isDowngrade = fix.isDowngrade === true;
      if (isDowngrade && isCriticalOrHigh) {
        const title = `Clear the advisories reached through ${parentList} without downgrading it: add an npm overrides entry that moves ${name} to a maintained version outside the advisory range, or replace ${parentList} if only a script the night's tests do not run uses it`;
        const doneCondition = `npm audit reports no critical or high advisory for ${name}`;
        const promptLines = [
          `Direct parents: ${parentList}`,
          `npm audit suggests ${fixVersion} (an older major), so do not downgrade ${fixName}.`,
          "Add an npm overrides entry in package.json to pin the vulnerable transitive dependency to a version outside the advisory range.",
          VERSION_LOOKUP_BUDGET,
        ];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      } else {
        const title = isDowngrade
          ? `Upgrade ${fixName} in package.json to the newest version that clears ${name} (npm audit suggests ${fixVersion}, an older major, so do not downgrade)`
          : `Upgrade ${fixName} to ${fixVersion} in package.json, which clears ${name}`;
        const doneCondition = `npm audit reports no advisories for ${name}`;
        const promptLines = [VERSION_LOOKUP_BUDGET];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      }
      continue;
    }

    // No fixAvailable object (fixAvailable is false, true, or missing)
    if (fix === false) {
      if (isCriticalOrHigh) {
        if (patchedExists === true) {
          // Case c: fixAvailable false, but patched version exists -> overrides job
          const title = `Add an npm overrides entry in package.json that pins ${name} to the lowest patched version outside the advisory range, then install`;
          const doneCondition = `npm audit reports no critical or high advisory for ${name}`;
          const promptLines = [
            `Direct parents: ${parentList}`,
            `A patched version of ${name} exists outside the advisory range (${detail.vulnerableRange}).`,
            "Add an npm overrides entry to pin it to the lowest patched version.",
            VERSION_LOOKUP_BUDGET,
          ];
          seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
        } else if (patchedExists === false && allDirectParentsAreDev(detail)) {
          // Case d: fixAvailable false, no patched version, only through devDependency
          const title = `Remove or replace the devDependency ${parentList}, which pulls in ${name} that has no patched version`;
          const doneCondition = `npm audit reports no critical or high advisory for ${name}`;
          const promptLines = [
            `Direct parents (devDependencies): ${parentList}`,
            `${name} has no patched version (every published version is inside the advisory range).`,
            "Update every package.json script that names the devDependency (for example swap taper for tape, which the patient already uses).",
            "Remove it if no script or test needs it; never touch runtime dependencies this way.",
            "The night's test command must still pass.",
          ];
          seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
        } else {
          // Case e: No patched version and reached through runtime dependency, or patchedVersionExists false for low/moderate
          const reason = patchedExists === false
            ? `every published version of ${name} is inside the advisory range`
            : `no patched version available and reached through runtime dependency ${parentList}`;
          noSafeFix.push({ name, severity, reason });
        }
      } else {
        // Moderate/low with fixAvailable false: keep today's behavior (overrides job)
        const title = `Add an npm overrides entry in package.json that pins ${name} to the lowest version that clears the advisories, then install`;
        const doneCondition = `npm audit reports no advisories for ${name}`;
        seeds.push({
          concern: "security",
          title,
          doneCondition,
          promptNote: VERSION_LOOKUP_BUDGET,
        });
      }
    } else {
      // fixAvailable is true or missing: keep today's behavior (overrides job)
      const title = `Add an npm overrides entry in package.json that pins ${name} to the lowest version that clears the advisories, then install`;
      const doneCondition = `npm audit reports no advisories for ${name}`;
      seeds.push({
        concern: "security",
        title,
        doneCondition,
        promptNote: VERSION_LOOKUP_BUDGET,
      });
    }
  }

  // Store noSafeFix for the plan
  (seeds as any)._noSafeFix = noSafeFix;

  // deps — one job per outdated package, sorted. Dependency-version changes
  // come before the code changes that may follow from them.
  for (const name of [...vitals.outdated.names].sort(compareStrings)) {
    seeds.push({
      concern: "deps",
      title: `Update ${name} to the latest version`,
      doneCondition: `npm outdated no longer lists ${name}`,
    });
  }

  // smells — the Sonar findings, mechanical cleanups first and
  // behavior-changing fixes last.
  if (vitals.sonar.status === "ok") {
    const metrics = vitals.sonar.metrics;
    if (positive(metrics.codeSmells)) {
      seeds.push({
        concern: "smells",
        title: `Clear the ${metrics.codeSmells} SonarQube code smells`,
        doneCondition: "SonarQube reports 0 code smells for the patient project",
      });
    }
    if (positive(metrics.securityHotspots)) {
      seeds.push({
        concern: "smells",
        title: `Review and clear the ${metrics.securityHotspots} SonarQube security hotspots`,
        doneCondition: "SonarQube reports 0 security hotspots in need of review",
      });
    }
    if (positive(metrics.vulnerabilities)) {
      seeds.push({
        concern: "smells",
        title: `Clear the ${metrics.vulnerabilities} SonarQube-reported vulnerabilities`,
        doneCondition: "SonarQube reports 0 vulnerabilities for the patient project",
      });
    }
    if (positive(metrics.bugs)) {
      seeds.push({
        concern: "smells",
        title: `Clear the ${metrics.bugs} SonarQube reliability bugs`,
        doneCondition: "SonarQube reports 0 bugs for the patient project",
      });
    }
  }

  // bugs — one job per open issue, in the order the caller gave them.
  for (const issue of openIssues) {
    const label = `issue #${issue.number}`;
    const summary = issue.title?.trim();
    seeds.push({
      concern: "bugs",
      title: summary ? `Fix ${label}: ${summary}` : `Fix ${label}`,
      doneCondition: `npm test passes with a regression test for ${label}`,
      ...(issue.summary !== undefined ? { promptNote: `The patient's ${label} says: ${issue.summary}` } : {}),
    });
  }

  const keep = planConcernFilter();
  const selected = keep === undefined ? seeds : seeds.filter((seed) => keep.has(seed.concern));
  const jobs = selected.slice(0, PLAN_JOB_CAP).map((seed, index) => toJob(seed, index));
  // Extract noSafeFix from seeds (stored as a symbol property)
  const extractedNoSafeFix = (seeds as any)._noSafeFix ?? [];
  return {
    jobs,
    totalFindings: selected.length,
    droppedCount: Math.max(0, selected.length - jobs.length),
    noSafeFix: extractedNoSafeFix,
  };
}

/** A job before it gets its id, branch and prompt. Internal only. */
interface JobSeed {
  concern: Concern;
  title: string;
  doneCondition: string;
  /** Extra lines for the Surgeon's prompt (e.g. what an open issue says); several lines are joined with newlines. */
  promptNote?: string;
}

function testsSeed(tests: VitalsTestResult): JobSeed {
  if (tests.failed !== null && tests.failed > 0) {
    return {
      concern: "tests",
      title: `Fix the ${tests.failed} failing tests`,
      doneCondition: `npm test exits 0 and reports ${tests.passed ?? 0} passing and 0 failing`,
    };
  }
  // No count to name (unparseable output, or the runner itself failed): the
  // exit status is the concrete check.
  return { concern: "tests", title: "Make npm test exit 0", doneCondition: "npm test exits 0" };
}

/**
 * LAZARUS_PLAN_CONCERNS: an optional comma list of concerns (build, tests,
 * security, deps, smells, bugs). When it names at least one known concern,
 * planJobs keeps only those concerns, in the normal order, before the job cap
 * and before ids are given, so ids stay J01, J02, ... Unknown names are
 * ignored; an empty result keeps the full plan. Unset, the plan is unchanged.
 */
export const PLAN_CONCERNS_ENV = "LAZARUS_PLAN_CONCERNS";

/** The fast-path budget line for security jobs that must find a version themselves. */
const VERSION_LOOKUP_BUDGET =
  "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.";

/** Per-concern how-to for the Surgeon's prompt, written for an npm library. */
const CONCERN_GUIDANCE: Record<Concern, string> = {
  build: "Keep the change minimal and covered by the existing tests.",
  tests:
    "Run the test command in LAZARUS_PATIENT_TEST_COMMAND when set (else npm test), fix the code or the test that is wrong, and do not delete or skip tests.",
  security:
    "Change package.json (and package-lock.json if it exists) to a version that clears it, install with the command in LAZARUS_PATIENT_INSTALL_COMMAND when set (else npm install), then check with the done condition's command. Do not touch source files unless the new version breaks a test. If the package is not listed in package.json, upgrade its parent or add an npm overrides entry; never edit node_modules. Install at most twice. Run npm audit once at the end to confirm, not after every step.",
  deps: "Change package.json (and package-lock.json if it exists) to a version that clears it, install with the command in LAZARUS_PATIENT_INSTALL_COMMAND when set (else npm install), then check with the done condition's command. Do not touch source files unless the new version breaks a test. Install at most twice. Run npm audit once at the end to confirm, not after every step.",
  smells: "Keep the change minimal and covered by the existing tests.",
  bugs: "Keep the change minimal and covered by the existing tests.",
};

/** Fills in the id, branch and tirionPrompt from the seed and its position. */
function toJob(seed: JobSeed, index: number): Job {
  const id = `J${String(index + 1).padStart(2, "0")}`;
  const branch = `lazarus/job-${id}`;
  const lines = [
    "You are the Surgeon on the Lazarus night crew.",
    `Your current directory is a git worktree of the patient, already on branch ${branch}. Work only here: do not cd to another checkout, do not switch branches, and do not commit; the Surgeon commits your changes.`,
    `Job ${id} (concern: ${seed.concern}): ${seed.title}`,
    `Done when: ${seed.doneCondition}`,
  ];
  if (seed.promptNote !== undefined) {
    lines.push(seed.promptNote);
  }
  lines.push(CONCERN_GUIDANCE[seed.concern]);
  lines.push("Do not run the patient's whole test suite; the Verifier runs it after you. Run at most the one or two test files that cover what you changed.");
  lines.push("Aim to finish in under 10 minutes. Prefer the change the job title names over research.");
  lines.push("Change only what this job needs; leave the work on the branch for the Verifier.");
  lines.push(
    "Do not create files in the repository root, do not commit node_modules, coverage or .nyc_output, and stop as soon as the done condition holds.",
  );
  return {
    id,
    concern: seed.concern,
    title: seed.title,
    doneCondition: seed.doneCondition,
    branch,
    tirionPrompt: lines.join("\n"),
  };
}

/** The concern filter from LAZARUS_PLAN_CONCERNS, or undefined when it selects nothing. */
function planConcernFilter(): Set<Concern> | undefined {
  const raw = process.env[PLAN_CONCERNS_ENV];
  if (raw === undefined || raw.trim() === "") {
    return undefined;
  }
  const keep = new Set<Concern>();
  for (const part of raw.split(",")) {
    const name = part.trim();
    if ((CONCERN_ORDER as readonly string[]).includes(name)) {
      keep.add(name as Concern);
    }
  }
  return keep.size === 0 ? undefined : keep;
}

function positive(value: number | null): boolean {
  return value !== null && value > 0;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// ---------------------------------------------------------------------------
// the model-backed seam, not wired into the night yet
// ---------------------------------------------------------------------------

/**
 * The model planner the later Omega agent step will provide
 * (docs/PLAN.md: "Omega agent step that orders the jobs, with a fixed rule
 * order as fallback"). Nothing in the night calls it by default; when the
 * model version lands it plugs in here and planJobs stays the fallback.
 */
export type ModelPlanner = (vitals: PatientVitals, openIssues: readonly OpenIssue[]) => Plan | Promise<Plan>;

/**
 * The Omega agent run function (`runAgent` from omega-sdk), narrowed to what
 * the planner seam needs: the agent definition and the user prompt in, the
 * run's final content out. It is injected from the night runner so tests can
 * replace it with a fake that returns fixed strings.
 */
export type OmegaAgentRunner = (
  agent: OmegaAgent,
  input: string,
) => Promise<Pick<RunOutput, "content"> & Partial<Pick<RunOutput, "traceId">>>;

/**
 * The reserved hook for the model-backed planner. Not called by the night
 * runner: without an injected planner it simply falls back to planJobs.
 */
export async function planJobsWithModel(
  vitals: PatientVitals,
  openIssues: readonly OpenIssue[] = [],
  modelPlanner?: ModelPlanner,
): Promise<Plan> {
  if (modelPlanner === undefined) {
    return planJobs(vitals, openIssues);
  }
  return modelPlanner(vitals, openIssues);
}

// ---------------------------------------------------------------------------
// the night step: plan, log plan.ready, checkpoint
// ---------------------------------------------------------------------------

export interface BuildPlanOptions {
  /** The vitals Triage recorded. */
  vitals: PatientVitals;
  /** Open issues on the patient, when the caller has them. */
  openIssues?: readonly OpenIssue[];
  logger?: JsonlLogger;
  checkpoints?: CheckpointStore;
  /** Environment for the planner mode (PLANNER_MODE, NVIDIA_API_KEY). Defaults to an empty env. */
  env?: NodeJS.ProcessEnv;
  /** The Omega agent run function for the agent planner path. */
  plannerRunner?: OmegaAgentRunner;
}

/**
 * Plans the night's treatment and records that it happened: one plan.ready
 * event through the logger and a planner:plan checkpoint through the store,
 * so a resumed night returns the recorded plan instead of planning twice.
 */
export async function buildPlan(options: BuildPlanOptions): Promise<Plan> {
  const { vitals, logger, checkpoints } = options;
  const openIssues = options.openIssues ?? [];

  const records = checkpoints === undefined ? [] : await checkpoints.load();
  const previous = records.find((record) => record.jobId === PLANNER_JOB && record.step === PLANNER_STEP);
  if (previous?.status === "done" && previous.detail !== undefined) {
    await logger?.log({
      agent: "planner",
      event: "plan.step.skipped",
      job: PLANNER_JOB,
      detail: { step: PLANNER_STEP },
    });
    return previous.detail as Plan;
  }

  await logger?.log({
    agent: "planner",
    event: "plan.step.started",
    job: PLANNER_JOB,
    detail: { step: PLANNER_STEP },
  });
  try {
    await checkpoints?.markStep(PLANNER_JOB, PLANNER_STEP, "running");
    const plan = planJobs(vitals, openIssues);
    await checkpoints?.markStep(PLANNER_JOB, PLANNER_STEP, "done", undefined, plan);
    await logger?.log({
      agent: "planner",
      event: "plan.step.finished",
      job: PLANNER_JOB,
      detail: { step: PLANNER_STEP },
    });
    await logger?.log({
      agent: "planner",
      event: "plan.ready",
      job: PLANNER_JOB,
      detail: {
        jobCount: plan.jobs.length,
        droppedCount: plan.droppedCount,
        firstTitles: plan.jobs.slice(0, 5).map((job) => job.title),
        noSafeFix: plan.noSafeFix,
      },
    });
    return plan;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await checkpoints?.markStep(PLANNER_JOB, PLANNER_STEP, "failed", undefined, { error });
    await logger?.log({
      agent: "planner",
      event: "plan.step.failed",
      job: PLANNER_JOB,
      detail: { step: PLANNER_STEP, error },
    });
    throw err;
  }
}
