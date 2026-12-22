import type { OmegaAgent, RunOutput } from "@future-agi/omega-sdk";
import type { CheckpointStore } from "../state/checkpoint-store.js";
import type { JsonlLogger } from "../log/jsonl-logger.js";
import type { PatientVitals, VitalsTestResult, AuditDetail, AuditChainEntry, SonarIssue, FailedTestGroup, CoverageGap } from "./triage.js";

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
export type Concern = "build" | "tests" | "security" | "deps" | "smells" | "bugs" | "coverage";

/**
 * The fixed treatment order, safest concern first. The `coverage` concern is
 * last: the crew plans tests for lines no test runs only once everything
 * else is on its way, so coverage jobs never precede a repair job.
 */
export const CONCERN_ORDER: readonly Concern[] = ["build", "tests", "security", "deps", "smells", "bugs", "coverage"];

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
  /** For per-file SonarQube jobs: the specific issues this job should clear. */
  sonarIssues?: { file: string; rule: string; line: number | null }[];
  /** For per-file test jobs: the failing test names this job should fix. */
  targetTests?: string[];
  /** For per-file test jobs: the test file this job should fix. */
  testFile?: string;
  /** For coverage jobs: the untested lines this job should cover. */
  coverageTarget?: { file: string; lines: number[] };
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
  /** Low or moderate findings that were not planned because no safe fix exists. */
  skippedNoSafeFix: SkippedNoSafeFixEntry[];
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

/** A low or moderate finding that was not planned because no safe fix exists. */
export interface SkippedNoSafeFixEntry {
  /** The vulnerable package name. */
  name: string;
  /** The advisory severity. */
  severity: "low" | "moderate";
  /** Plain reason why no job was planned. */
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
  // down the plan. When triage grouped the failures by test file, one job per
  // file instead of one job for everything: a single job for every failing
  // test has a done condition that can never hold.
  // A suite triage measured at FAST_SUITE_MAX_SECONDS or less is cheap enough
  // to run whole: the guidance below then tells the Surgeon to do so instead
  // of hiding behind single files. An absent duration stays "unknown".
  const suiteSeconds = vitals.tests.durationSeconds;
  if (vitals.tests.failed !== 0 || vitals.tests.exitCode !== 0) {
    const failedGroups = vitals.tests.failedGroups ?? [];
    if (failedGroups.some((group) => group.file !== "")) {
      seeds.push(...testsGroupSeeds(failedGroups, suiteSeconds));
    } else {
      seeds.push(testsSeed(vitals.tests));
    }
  }

  // security — group transitive packages by their first direct parent, then plan per parent.
  const securityPackages = [...vitals.audit.packages].sort(compareStrings);
  const noSafeFix: NoSafeFixEntry[] = [];
  const skippedNoSafeFix: SkippedNoSafeFixEntry[] = [];

  // Helper to get a package's own severity from its detail
  const getSeverity = (name: string): "critical" | "high" | "moderate" | "low" | "info" => {
    const detail = vitals.audit.details?.[name];
    if (detail?.severity) return detail.severity;
    // Fallback: infer from counts (for legacy format without details)
    if (vitals.audit.counts.critical > 0) return "critical";
    if (vitals.audit.counts.high > 0) return "high";
    if (vitals.audit.counts.moderate > 0) return "moderate";
    if (vitals.audit.counts.low > 0) return "low";
    return "info";
  };

  // Helper to check if all directParents are devDependencies (from triage annotation)
  const allDirectParentsAreDev = (detail: { directParentsAreDev?: boolean; directParents?: string[] }): boolean => {
    if (!detail.directParents || detail.directParents.length === 0) return false;
    return detail.directParentsAreDev === true;
  };

  // Narrow severity to low/moderate for skippedNoSafeFix
  const toSkippedSeverity = (sev: string): "low" | "moderate" =>
    (sev === "moderate" ? "moderate" : "low") as "low" | "moderate"; // info and critical/high are treated as low (should not reach here for critical/high)

  // Group packages by their first direct parent
  const parentGroups = new Map<string, string[]>();
  const noParentPackages: string[] = [];

  for (const name of securityPackages) {
    const detail = vitals.audit.details?.[name];
    if (detail?.directParents && detail.directParents.length > 0) {
      const parent = detail.directParents[0];
      const existing = parentGroups.get(parent);
      if (existing !== undefined) {
        existing.push(name);
      } else {
        parentGroups.set(parent, [name]);
      }
    } else {
      noParentPackages.push(name);
    }
  }

  // Plan jobs per parent group
  for (const [parent, packages] of parentGroups) {
    // Sort packages for deterministic output
    packages.sort(compareStrings);

    // Get details for all packages in this group
    const details = packages.map((name) => vitals.audit.details?.[name]).filter(Boolean) as AuditDetail[];
    const firstDetail = details[0];

    // Check if this parent is a devDependency
    const parentIsDev = firstDetail ? allDirectParentsAreDev(firstDetail) : false;

    // Check if any package has a fixAvailable object that is NOT a downgrade
    const hasUpgradeFix = details.some(
      (d) => d.fixAvailable && typeof d.fixAvailable === "object" && d.fixAvailable.isDowngrade !== true
    );

    // Check if any package has a downgrade fix
    const hasDowngradeFix = details.some(
      (d) => d.fixAvailable && typeof d.fixAvailable === "object" && d.fixAvailable.isDowngrade === true
    );

    // Check if ALL packages have fixAvailable === false
    const allFixUnavailable = details.every((d) => d.fixAvailable === false);

    // For critical/high, check the highest severity in the group
    const groupSeverity = details.reduce((max, d) => {
      const order = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
      return order[d.severity] > order[max] ? d.severity : max;
    }, "info" as "info" | "low" | "moderate" | "high" | "critical");
    const isCriticalOrHigh = groupSeverity === "critical" || groupSeverity === "high";

    if (hasUpgradeFix && isCriticalOrHigh) {
      // Case a: fixAvailable object that is not a downgrade -> plan upgrade job
      // Find the fixAvailable to use (prefer non-downgrade, first one)
      const fixDetail = details.find(
        (d) => d.fixAvailable && typeof d.fixAvailable === "object" && d.fixAvailable.isDowngrade !== true
      );
      const fix = fixDetail!.fixAvailable as { name: string; version: string; isSemVerMajor: boolean };
      const listed = packages.slice(0, 5).join(", ");
      const more = packages.length > 5 ? ` and ${packages.length - 5} more` : "";
      const title = `Upgrade ${fix.name} to ${fix.version} in package.json, which clears ${listed}${more}`;
      const doneCondition = `npm audit reports no advisories for ${packages[0]}`;
      const promptLines: string[] = [];
      promptLines.push(
        `Set ${fix.name} to ${fix.version} in package.json exactly as npm audit suggests, install once, then check the done condition. Do not look up other versions with npm view unless that install fails.`,
      );
      if (packages.length > 1) {
        promptLines.push(
          "npm audit expects the other listed packages to clear with this upgrade. Do not chase them one by one; the job is done when the done condition holds.",
        );
      }
      seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
    } else if (parentIsDev && allFixUnavailable && isCriticalOrHigh) {
      // Case b: parent is devDependency and every detail has fixAvailable false -> remove or replace
      const vulnList = packages.join(", ");
      const title = `Remove or replace the devDependency ${parent}, which pulls in ${vulnList} that have no safe upgrade`;
      const doneCondition = `npm audit reports no critical or high advisory for ${packages.join(", ")}`;
      const promptLines = [
        `Direct parents (devDependencies): ${parent}`,
        `${vulnList} have no patched version (every published version is inside the advisory range).`,
        "Update every package.json script that names the devDependency (for example swap taper for tape, which the patient already uses).",
        "Remove it if no script or test needs it; never touch runtime dependencies this way.",
        "The night's test command must still pass.",
        "Install once.",
      ];
      seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
    } else if (hasDowngradeFix && isCriticalOrHigh) {
      // Case c: only fix is a downgrade -> plan overrides job (prompt-94 case b)
      const fixDetail = details.find(
        (d) => d.fixAvailable && typeof d.fixAvailable === "object" && d.fixAvailable.isDowngrade === true
      );
      const fix = fixDetail!.fixAvailable as { name: string; version: string; isSemVerMajor: boolean; isDowngrade: boolean };
      // The leaves of the chain that no pin can ever fix: every published
      // version sits inside the advisory range (patchedVersionExists false, or
      // the vulnerable range is "*").
      const noPatchedLeaves = packages.filter((name) => {
        const d = vitals.audit.details?.[name];
        return name !== parent && d !== undefined && (d.patchedVersionExists === false || d.vulnerableRange === "*");
      });
      // An intermediate sits between the direct parent and those leaves. Two
      // ways one can hide, checked in order. Overriding that one package,
      // scoped under the parent, drops the whole chain; pinning the leaves can
      // never work.
      // - via-only (prompt 119): a package whose advisory is only "via" its
      //   dependencies has no details entry at all — only audit.chain records
      //   it — so walk from the leaves up through the chain effects toward the
      //   direct parent and take the first via-only package whose own range
      //   has an upper bound (e.g. istanbul-lib-instrument "<=1.10.2").
      // - own advisory (prompt 115): a chain package (not the parent) whose
      //   own advisory has an upper bound, so a newer major exists outside it,
      //   and whose via strings (recorded from the same audit graph the
      //   effects walk uses for directParents) name the leaves below it.
      const intermediate = noPatchedLeaves.length > 0
        ? (findViaOnlyIntermediate(vitals.audit.chain, noPatchedLeaves, parent) ??
          packages.find((name) => {
            if (name === parent) return false;
            const d = vitals.audit.details?.[name];
            if (!d) return false;
            if (d.patchedVersionExists === false || d.vulnerableRange === "*") return false;
            if (!d.vulnerableRange.includes("<")) return false;
            return d.via.some((v) => noPatchedLeaves.includes(v));
          }))
        : undefined;
      if (intermediate !== undefined) {
        // Case c': override the intermediate under the direct parent instead
        // of pinning leaves that have no patched version at all.
        // A via-only intermediate has no details entry: its range rides in the chain.
        const intermediateRange =
          vitals.audit.details?.[intermediate]?.vulnerableRange ?? vitals.audit.chain?.[intermediate]?.range ?? "*";
        const upperMajor = upperBoundMajor(intermediateRange);
        const major = upperMajor !== null ? upperMajor + 1 : null;
        const leafList = noPatchedLeaves.join(", ");
        const example = major !== null ? ` (for example "${parent}": { "${intermediate}": "^${major}.0.0" })` : "";
        const title = `Add an npm overrides entry under ${parent} that moves ${intermediate} to the newest major outside ${intermediateRange}${example}, which drops ${leafList}; check that ${parent} still loads it, then install`;
        const doneCondition = `npm audit reports no critical or high advisory for ${intermediate}, ${leafList}`;
        const promptLines = [
          `This job covers: ${intermediate}, ${leafList}`,
          `Direct parents: ${parent}`,
          `Pinning ${leafList} can never work: every published version is inside the advisory range. Override ${intermediate} instead, scoped under ${parent} in the npm overrides of package.json.`,
          `The example major is the smallest one outside ${intermediateRange}; if a newer major exists that ${parent} still loads, prefer it.`,
          `npm audit suggests ${fix.version} (an older major), so do not downgrade ${fix.name}.`,
          VERSION_LOOKUP_BUDGET,
        ];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      } else {
        const vulnList = packages.join(", ");
        const title = `Clear the advisories reached through ${parent} without downgrading it: add an npm overrides entry that moves ${vulnList} to a maintained version outside the advisory range, or replace ${parent} if only a script the night's tests do not run uses it`;
        const doneCondition = `npm audit reports no critical or high advisory for ${packages.join(", ")}`;
        const promptLines = [
          `This job covers: ${packages.join(", ")}`,
          `Direct parents: ${parent}`,
          `npm audit suggests ${fix.version} (an older major), so do not downgrade ${fix.name}.`,
          "Add an npm overrides entry in package.json to pin the vulnerable transitive dependencies to versions outside the advisory range.",
          "If a direct parent is only used by a script the night's tests do not run, consider replacing that parent instead.",
          VERSION_LOOKUP_BUDGET,
        ];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      }
    } else if (isCriticalOrHigh) {
      // Case d: runtime parent, no patched version (or other cases) -> noSafeFix
      for (const name of packages) {
        const detail = vitals.audit.details?.[name];
        const patchedExists = detail?.patchedVersionExists;
        const reason = patchedExists === false
          ? `every published version of ${name} is inside the advisory range`
          : `no safe fix available and reached through runtime dependency ${parent}`;
        // Only critical/high go to noSafeFix
        const sev = detail?.severity ?? groupSeverity;
        if (sev === "critical" || sev === "high") {
          noSafeFix.push({ name, severity: sev, reason });
        }
      }
    } else {
      // Low/moderate packages: keep today's behavior (overrides job for fixAvailable false/true)
      // But if patchedVersionExists is false, they get no job (not in noSafeFix)
      // If only fix is a downgrade, they get no job and go to skippedNoSafeFix
      for (const name of packages) {
        const detail = vitals.audit.details?.[name];
        const patchedExists = detail?.patchedVersionExists;
        const fix = detail?.fixAvailable;

        if (patchedExists === false || detail?.vulnerableRange === "*") {
          // Low/moderate with no patched version (a "*" range covers every
          // published version) -> no job, add to skippedNoSafeFix
          const sev = toSkippedSeverity(detail?.severity ?? "low");
          skippedNoSafeFix.push({ name, severity: sev, reason: "no patched version exists" });
        } else if (fix === false) {
          const title = `Add an npm overrides entry in package.json that pins ${name} to the lowest version that clears the advisories, then install`;
          const doneCondition = `npm audit reports no advisories for ${name}`;
          seeds.push({
            concern: "security",
            title,
            doneCondition,
            promptNote: VERSION_LOOKUP_BUDGET,
          });
        } else if (fix && typeof fix === "object") {
          const isDowngrade = fix.isDowngrade === true;
          if (isDowngrade) {
            // Low/moderate with downgrade-only fix -> no job, add to skippedNoSafeFix
            const sev = toSkippedSeverity(detail?.severity ?? "low");
            skippedNoSafeFix.push({ name, severity: sev, reason: "only fix npm offers is an older major" });
          } else {
            const title = `Upgrade ${fix.name} to ${fix.version} in package.json, which clears ${name}`;
            const doneCondition = `npm audit reports no advisories for ${name}`;
            const promptLines = [
              `Set ${fix.name} to ${fix.version} in package.json exactly as npm audit suggests, install once, then check the done condition. Do not look up other versions with npm view unless that install fails.`,
            ];
            seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
          }
        } else {
          // fixAvailable is true or missing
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
    }
  }

  // Handle packages with no direct parent
  for (const name of noParentPackages) {
    const detail = vitals.audit.details?.[name];
    const severity = getSeverity(name);
    const isCriticalOrHigh = severity === "critical" || severity === "high";
    const patchedExists = detail?.patchedVersionExists;
    const fix = detail?.fixAvailable;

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

    // Transitive with no parent found
    if (fix && typeof fix === "object") {
      const isDowngrade = fix.isDowngrade === true;
      if (isDowngrade && isCriticalOrHigh) {
        const title = `Clear the advisories reached through unknown parent without downgrading it: add an npm overrides entry that moves ${name} to a maintained version outside the advisory range`;
        const doneCondition = `npm audit reports no critical or high advisory for ${name}`;
        const promptLines = [
          `Direct parents: unknown parent`,
          `npm audit suggests ${fix.version} (an older major), so do not downgrade ${fix.name}.`,
          "Add an npm overrides entry in package.json to pin the vulnerable transitive dependency to a version outside the advisory range.",
          VERSION_LOOKUP_BUDGET,
        ];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      } else if (isCriticalOrHigh) {
        // Non-downgrade fix for critical/high
        const title = `Upgrade ${fix.name} to ${fix.version} in package.json, which clears ${name}`;
        const doneCondition = `npm audit reports no advisories for ${name}`;
        const promptLines = [
          `Set ${fix.name} to ${fix.version} in package.json exactly as npm audit suggests, install once, then check the done condition. Do not look up other versions with npm view unless that install fails.`,
        ];
        seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
      } else {
        // Low/moderate
        if (detail.vulnerableRange === "*") {
          // A "*" range covers every published version: no patched version.
          skippedNoSafeFix.push({ name, severity: toSkippedSeverity(severity), reason: "no patched version exists" });
        } else if (isDowngrade) {
          // Low/moderate with downgrade-only fix -> no job, add to skippedNoSafeFix
          skippedNoSafeFix.push({ name, severity: toSkippedSeverity(severity), reason: "only fix npm offers is an older major" });
        } else {
          const title = `Upgrade ${fix.name} to ${fix.version} in package.json, which clears ${name}`;
          const doneCondition = `npm audit reports no advisories for ${name}`;
          const promptLines = [
            `Set ${fix.name} to ${fix.version} in package.json exactly as npm audit suggests, install once, then check the done condition. Do not look up other versions with npm view unless that install fails.`,
          ];
          seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
        }
      }
    } else if (fix === false) {
      if (isCriticalOrHigh) {
        if (patchedExists === true) {
          const title = `Add an npm overrides entry in package.json that pins ${name} to the lowest patched version outside the advisory range, then install`;
          const doneCondition = `npm audit reports no critical or high advisory for ${name}`;
          const promptLines = [
            `Direct parents: unknown parent`,
            `A patched version of ${name} exists outside the advisory range (${detail.vulnerableRange}).`,
            "Add an npm overrides entry to pin it to the lowest patched version.",
            VERSION_LOOKUP_BUDGET,
          ];
          seeds.push({ concern: "security", title, doneCondition, promptNote: promptLines.join("\n") });
        } else {
          // No patched version -> noSafeFix (critical/high only)
          if (isCriticalOrHigh) {
            const reason = patchedExists === false
              ? `every published version of ${name} is inside the advisory range`
              : `no safe fix available and no direct parent found`;
            noSafeFix.push({ name, severity, reason });
          }
        }
      } else {
        // Low/moderate
        if (patchedExists === false || detail.vulnerableRange === "*") {
          // Low/moderate with no patched version (a "*" range covers every
          // published version) -> no job, add to skippedNoSafeFix
          const sev = toSkippedSeverity(severity);
          skippedNoSafeFix.push({ name, severity: sev, reason: "no patched version exists" });
        } else {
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
    } else {
      // fixAvailable is true or missing
      if (patchedExists === false || detail.vulnerableRange === "*") {
        // Low/moderate with no patched version (a "*" range covers every
        // published version) -> no job, add to skippedNoSafeFix
        const sev = toSkippedSeverity(severity);
        skippedNoSafeFix.push({ name, severity: sev, reason: "no patched version exists" });
      } else {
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
  }

  // Store noSafeFix for the plan
  (seeds as any)._noSafeFix = noSafeFix;
  (seeds as any)._skippedNoSafeFix = skippedNoSafeFix;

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
    const issues = vitals.sonar.issues ?? [];
    if (issues.length > 0) {
      // Group issues by file path and type, then split into chunks of max 5
      const issuesByFileAndType = new Map<string, Map<string, SonarIssue[]>>();
      for (const issue of issues) {
        const fileMap = issuesByFileAndType.get(issue.filePath) ?? new Map();
        const typeIssues = fileMap.get(issue.type) ?? [];
        typeIssues.push(issue);
        fileMap.set(issue.type, typeIssues);
        issuesByFileAndType.set(issue.filePath, fileMap);
      }
      // Sort file paths for deterministic order
      const sortedFilePaths = [...issuesByFileAndType.keys()].sort(compareStrings);
      // Type order: CODE_SMELL, VULNERABILITY, BUG (matching the old single-job order)
      const typeOrder = ["CODE_SMELL", "VULNERABILITY", "BUG"] as const;
      for (const filePath of sortedFilePaths) {
        const fileMap = issuesByFileAndType.get(filePath)!;
        for (const type of typeOrder) {
          const typeIssues = fileMap.get(type);
          if (!typeIssues || typeIssues.length === 0) continue;
          // Sort issues by line number (null lines last), then by rule for determinism
          typeIssues.sort((a, b) => {
            const aLine = a.line ?? Number.MAX_SAFE_INTEGER;
            const bLine = b.line ?? Number.MAX_SAFE_INTEGER;
            if (aLine !== bLine) return aLine - bLine;
            return a.rule.localeCompare(b.rule);
          });
          // Split into chunks of max 5
          for (let i = 0; i < typeIssues.length; i += 5) {
            const chunk = typeIssues.slice(i, i + 5);
            const typeLabelSingular = type === "CODE_SMELL" ? "code smell" : type === "VULNERABILITY" ? "vulnerability" : "bug";
            const typeLabel = chunk.length === 1 ? typeLabelSingular : typeLabelSingular + "s";
            const title = `Fix ${chunk.length} SonarQube ${typeLabel} in ${filePath}`;
            const doneCondition = `SonarQube reports none of these issues in ${filePath}`;
            const promptLines = chunk.map((iss) => `${iss.rule} line ${iss.line ?? "?"}: ${iss.message}`);
            seeds.push({
              concern: "smells",
              title,
              doneCondition,
              promptNote: [...promptLines, ...SONAR_FIX_RULES].join("\n"),
              sonarIssues: chunk.map((iss) => ({ file: iss.filePath, rule: iss.rule, line: iss.line })),
            });
          }
        }
      }
      // Security hotspots stay as a single job (not split by file)
      if (positive(metrics.securityHotspots)) {
        seeds.push({
          concern: "smells",
          title: `Review and clear the ${metrics.securityHotspots} SonarQube security hotspots`,
          doneCondition: "SonarQube reports 0 security hotspots in need of review",
        });
      }
    } else {
      // No issues list: fall back to today's single jobs per metric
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

  // coverage — tests for the lines no test runs, last of all concerns: the
  // crew reaches them only when every other job is already planned.
  seeds.push(...coverageSeeds(vitals.tests.coverageGaps ?? [], suiteSeconds));

  const keep = planConcernFilter();
  const selected = keep === undefined ? seeds : seeds.filter((seed) => keep.has(seed.concern));
  const jobs = selected.slice(0, PLAN_JOB_CAP).map((seed, index) => toJob(seed, index));
  // Extract noSafeFix from seeds (stored as a symbol property)
  const extractedNoSafeFix = (seeds as any)._noSafeFix ?? [];
  const extractedSkippedNoSafeFix = (seeds as any)._skippedNoSafeFix ?? [];
  return {
    jobs,
    totalFindings: selected.length,
    droppedCount: Math.max(0, selected.length - jobs.length),
    noSafeFix: extractedNoSafeFix,
    skippedNoSafeFix: extractedSkippedNoSafeFix,
  };
}

/** A job before it gets its id, branch and prompt. Internal only. */
interface JobSeed {
  concern: Concern;
  title: string;
  doneCondition: string;
  /** Extra lines for the Surgeon's prompt (e.g. what an open issue says); several lines are joined with newlines. */
  promptNote?: string;
  /** For per-file SonarQube jobs: the specific issues this job should clear. */
  sonarIssues?: { file: string; rule: string; line: number | null }[];
  /** For per-file test jobs: the failing test names this job should fix. */
  targetTests?: string[];
  /** For per-file test jobs: the test file this job should fix. */
  testFile?: string;
  /** For coverage jobs: the untested lines this job should cover. */
  coverageTarget?: { file: string; lines: number[] };
  /** The seconds triage measured the test suite in, when it is fast enough that the Surgeon may run it whole. */
  fastSuiteSeconds?: number;
}

/** How many uncovered lines one coverage job carries. */
const COVERAGE_CHUNK_SIZE = 12;

/**
 * One job per chunk of at most COVERAGE_CHUNK_SIZE uncovered lines of a file,
 * chunks in line order, files with the fewest uncovered lines first (ties by
 * file name). The re-sort keeps the job order independent of the report's.
 */
function coverageSeeds(gaps: readonly CoverageGap[], suiteSeconds: number | undefined): JobSeed[] {
  const seeds: JobSeed[] = [];
  const ordered = [...gaps].sort(
    (a, b) => a.lines.length - b.lines.length || compareStrings(a.file, b.file),
  );
  for (const gap of ordered) {
    for (let start = 0; start < gap.lines.length; start += COVERAGE_CHUNK_SIZE) {
      const chunk = gap.lines.slice(start, start + COVERAGE_CHUNK_SIZE);
      seeds.push({
        concern: "coverage",
        title: coverageTitle(gap.file, chunk),
        doneCondition: coverageDoneCondition(gap.file, chunk),
        promptNote: coveragePromptNote(gap.file, chunk),
        coverageTarget: { file: gap.file, lines: chunk },
        ...fastSuiteFields(suiteSeconds),
      });
    }
  }
  return seeds;
}

/**
 * "Add tests for 12 untested lines in request.js (lines 74 to 308)"; a one-line
 * chunk reads "Add a test for 1 untested line in lib/auth.js (line 23)".
 */
function coverageTitle(file: string, lines: readonly number[]): string {
  const count = lines.length;
  if (count === 1) {
    return `Add a test for 1 untested line in ${file} (line ${lines[0]})`;
  }
  return `Add tests for ${count} untested lines in ${file} (lines ${lines[0]} to ${lines[count - 1]})`;
}

/**
 * "new tests run at least 1 of the 12 untested lines in request.js from 74 to
 * 308 and no other test starts failing"; one line: "...1 of the 1 untested
 * line in lib/auth.js from 23 to 23...".
 */
function coverageDoneCondition(file: string, lines: readonly number[]): string {
  const count = lines.length;
  const unit = count === 1 ? "line" : "lines";
  return `new tests run at least 1 of the ${count} untested ${unit} in ${file} from ${lines[0]} to ${lines[count - 1]} and no other test starts failing`;
}

/** The rules every coverage job carries, learned from tests that call code without checking it. */
const COVERAGE_RULES: readonly string[] = [
  "Read those lines and the code around them, then add tests that make the library take these paths and assert what it returns, sends or emits. A test that only calls code without checking a result is not accepted.",
  "Put them in the existing test file for this area, or in a new tests/test-<topic>.js, in the style of the tests there. They run with tape on local servers only: no network.",
  "Do not change library code or existing tests. If a line cannot be reached, leave it and say so.",
  "If a new test shows a real bug in the library, do not change the library; describe the bug in your final answer.",
];

/** The prompt note of one coverage job: the line numbers, then the rules every coverage job carries. */
function coveragePromptNote(file: string, lines: readonly number[]): string {
  return [`Untested lines in ${file}: ${lines.join(", ")}`, ...COVERAGE_RULES, TIMEOUT_RULE].join("\n");
}

function testsSeed(tests: VitalsTestResult): JobSeed {
  if (tests.failed !== null && tests.failed > 0) {
    // The done condition has to be possible: the suite still reports the
    // passing tests plus the ones this job fixes, not only the passing ones
    // (the night of Dec 22 planned "1476 passing and 0 failing" for 34
    // failures and threw the fix away).
    const total = (tests.passed ?? 0) + tests.failed;
    return {
      concern: "tests",
      title: `Fix the ${tests.failed} failing tests`,
      doneCondition: `npm test exits 0 and reports ${total} passing and 0 failing`,
    };
  }
  // No count to name (unparseable output, or the runner itself failed): the
  // exit status is the concrete check.
  return { concern: "tests", title: "Make npm test exit 0", doneCondition: "npm test exits 0" };
}

/**
 * The tests concern split into one job per test file: the groups with a known
 * file, smallest group first and then by file name, and the group with no
 * known file ("") as one last job.
 */
function testsGroupSeeds(groups: readonly FailedTestGroup[], suiteSeconds: number | undefined): JobSeed[] {
  const seeds: JobSeed[] = [];
  const named = groups
    .filter((group) => group.file !== "")
    .sort((a, b) => a.names.length - b.names.length || compareStrings(a.file, b.file));
  for (const group of named) {
    seeds.push({
      concern: "tests",
      title: failingTestsTitle(group.names.length, `in ${group.file}`),
      doneCondition: failingTestsDone(group.names.length, group.file),
      promptNote: testsSplitNote(group, true),
      targetTests: group.names,
      testFile: group.file,
      ...fastSuiteFields(suiteSeconds),
    });
  }
  const unknown = groups.find((group) => group.file === "");
  if (unknown !== undefined) {
    seeds.push({
      concern: "tests",
      title: failingTestsTitle(unknown.names.length, "with no known file"),
      doneCondition: failingTestsDone(unknown.names.length, "unknown"),
      promptNote: testsSplitNote(unknown, false),
      targetTests: unknown.names,
    });
  }
  return seeds;
}

/** "Fix the 3 failing tests in <where>" / "Fix the 1 failing test in <where>". */
function failingTestsTitle(count: number, where: string): string {
  return count === 1
    ? `Fix the 1 failing test ${where}`
    : `Fix the ${count} failing tests ${where}`;
}

/** "the 3 failing tests in <file> pass and no other test starts failing" (singular: "passes"). */
function failingTestsDone(count: number, file: string): string {
  return count === 1
    ? `the 1 failing test in ${file} passes and no other test starts failing`
    : `the ${count} failing tests in ${file} pass and no other test starts failing`;
}

/**
 * How many distinct test names the prompt note of one split tests job lists.
 */
const MAX_PROMPT_TEST_NAMES = 20;

/** The timeout rule the split tests jobs carry; the coverage jobs share it. */
const TIMEOUT_RULE = "Wrap every command that can hang in timeout 60.";

/**
 * The shared-cause rules every split tests job carries, learned from the night
 * that threw away 32 fixed tests behind one impossible job.
 */
const TESTS_SPLIT_RULES: readonly string[] = [
  "Fix the shared cause, not each test one by one. Other files may fail for the same cause; that is fine, but keep the diff under 400 changed lines.",
  "If a TLS certificate fixture expired or is signed too weakly, sign a new certificate with the key that is already in the repo. Do not create new private keys.",
  "npm test also runs lint, which fails for older reasons. Do not fix lint.",
  TIMEOUT_RULE,
];

/**
 * The rule every tests job with a known file carries: a test that only fails
 * in the full run was poisoned by an earlier file, not by its own code.
 */
const SHARED_STATE_RULE =
  "If the file passes when it runs alone, an earlier test file in the same process leaves shared state behind (a pool, a global agent, a changed default). Find it by running that file together with the earlier ones, then fix the leak: in the library when the library shares state wrongly, else in the test file that leaves it behind.";

/** The rule every tests job with a known file carries: edit little, check early. */
const MINIMAL_EDIT_RULE =
  "Read at most a few files before the first edit. Make the smallest edit that could work early, run the check, then refine.";

/**
 * The suite counts as fast when triage measured it at this many seconds or
 * fewer; the whole suite is then cheap enough to run before and after the fix.
 */
const FAST_SUITE_MAX_SECONDS = 60;

/** The seed fields of a fast-suite job: its measured duration, or nothing when the suite is not fast. */
function fastSuiteFields(suiteSeconds: number | undefined): Pick<JobSeed, "fastSuiteSeconds"> {
  return suiteSeconds !== undefined && suiteSeconds <= FAST_SUITE_MAX_SECONDS
    ? { fastSuiteSeconds: suiteSeconds }
    : {};
}

/**
 * The whole-suite guidance of a fast suite, replacing the "do not run the whole
 * suite" line: it names the duration triage measured, not a fixed guess.
 */
function fastSuiteRule(durationSeconds: number): string {
  return `The whole suite takes about ${durationSeconds} seconds: run it with LAZARUS_PATIENT_TEST_COMMAND to reproduce the failure first, and once more at the end to check that nothing else broke. Send its output to a file and read only the lines with 'not ok'`;
}

/**
 * The prompt note of one split tests job: up to 20 distinct test names, the
 * errors, then the shared-cause rules. The jobs with a known file also carry
 * the shared-state and minimal-edit rules.
 */
function testsSplitNote(group: FailedTestGroup, fileKnown: boolean): string {
  const lines: string[] = [];
  const distinctNames = [...new Set(group.names)].slice(0, MAX_PROMPT_TEST_NAMES);
  for (const name of distinctNames) {
    lines.push(`Failing test: ${name}`);
  }
  for (const error of group.errors) {
    lines.push(`Error: ${error}`);
  }
  lines.push(...TESTS_SPLIT_RULES);
  if (fileKnown) {
    lines.push(SHARED_STATE_RULE);
    lines.push(MINIMAL_EDIT_RULE);
  }
  return lines.join("\n");
}

/**
 * LAZARUS_PLAN_CONCERNS: an optional comma list of concerns (build, tests,
 * security, deps, smells, bugs, coverage). When it names at least one known
 * concern,
 * planJobs keeps only those concerns, in the normal order, before the job cap
 * and before ids are given, so ids stay J01, J02, ... Unknown names are
 * ignored; an empty result keeps the full plan. Unset, the plan is unchanged.
 */
export const PLAN_CONCERNS_ENV = "LAZARUS_PLAN_CONCERNS";

/** The fast-path budget line for security jobs that must find a version themselves. */
const VERSION_LOOKUP_BUDGET =
  "Look up versions at most three times with npm view, then pick the newest version in the current major that clears the advisory.";

/**
 * The behaviour-preservation rules for SonarQube fix work, shared by the smells
 * and bugs concern guidance and the prompt notes of the per-file Sonar jobs.
 * Two Sonar fixes changed the patient's behaviour in night-50546059890; these
 * lines tell the Surgeon to keep the patient's behaviour exactly as it was.
 */
const SONAR_FIX_RULES: readonly string[] = [
  "Fix the listed issues without changing what the code does for any input. Do not change any existing test, and never edit an expected value in a test to make it pass.",
  "Never change a hash, cipher or signature algorithm, key size or encoding that a protocol or a published format requires (for example SHA-1 in OAuth 1.0 body hashes and HMAC-SHA1 signatures, or MD5 in HTTP Digest authentication). If the only fix for an issue is to change such an algorithm, leave the code as it is and write \"no safe fix: <rule> in <file> is required by <protocol>\" in your final answer.",
  "When adding a compare function to Array.prototype.sort, keep the default order exactly: compare by UTF-16 code units, for example `(a, b) => (a < b ? -1 : a > b ? 1 : 0)`. Do not use localeCompare, which depends on the locale and changes the order of mixed-case keys.",
  "Never add eslint-disable, NOSONAR or any other suppression comment.",
];

/** Per-concern how-to for the Surgeon's prompt, written for an npm library. */
const CONCERN_GUIDANCE: Record<Concern, string> = {
  build: "Keep the change minimal and covered by the existing tests.",
  tests:
    "Run the test command in LAZARUS_PATIENT_TEST_COMMAND when set (else npm test), fix the code or the test that is wrong, and do not delete or skip tests.",
  security:
    "Change package.json (and package-lock.json if it exists) to a version that clears it, install with the command in LAZARUS_PATIENT_INSTALL_COMMAND when set (else npm install), then check with the done condition's command. Do not touch source files unless the new version breaks a test. If the package is not listed in package.json, upgrade its parent or add an npm overrides entry; never edit node_modules. Install at most twice. Run npm audit once at the end to confirm, not after every step. Do not reformat or edit source or test files to satisfy a newer linter or formatter; the night's test command does not run lint. Change only the dependency unless a test fails because of the new version.",
  deps: "Change package.json (and package-lock.json if it exists) to a version that clears it, install with the command in LAZARUS_PATIENT_INSTALL_COMMAND when set (else npm install), then check with the done condition's command. Do not touch source files unless the new version breaks a test. Install at most twice. Run npm audit once at the end to confirm, not after every step. Do not reformat or edit source or test files to satisfy a newer linter or formatter; the night's test command does not run lint. Change only the dependency unless a test fails because of the new version.",
  smells: SONAR_FIX_RULES.join(" "),
  bugs: SONAR_FIX_RULES.join(" "),
  coverage:
    "Write new tests for the listed untested lines; never change library code or existing tests. Run only the tests you wrote, wrapped in timeout 60.",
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
  if (seed.fastSuiteSeconds !== undefined) {
    lines.push(fastSuiteRule(seed.fastSuiteSeconds));
  } else {
    lines.push("Do not run the patient's whole test suite; the Verifier runs it after you. Run at most the one or two test files that cover what you changed.");
  }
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
    sonarIssues: seed.sonarIssues,
    targetTests: seed.targetTests,
    testFile: seed.testFile,
    coverageTarget: seed.coverageTarget,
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

/**
 * Finds the intermediate package between a direct parent and the chain's
 * unfixable leaves by walking `audit.chain` upward: from each leaf through
 * the `effects` npm lists (the packages that depend on this one) toward the
 * direct parent. Only a via-only package qualifies — one whose advisory is
 * just "via" its dependencies, so it has no details entry of its own — and
 * its own range must carry an upper bound, because the job moves it to the
 * newest major outside that range. The direct parent itself never qualifies:
 * the override is scoped under it. Breadth-first, effects in the order npm
 * lists them, so the same vitals always give the same intermediate.
 */
function findViaOnlyIntermediate(
  chain: Record<string, AuditChainEntry> | undefined,
  leaves: readonly string[],
  directParent: string,
): string | undefined {
  if (chain === undefined) {
    return undefined;
  }
  const visited = new Set<string>(leaves);
  let frontier: readonly string[] = leaves;
  while (frontier.length > 0) {
    const next: string[] = [];
    for (const name of frontier) {
      const entry: AuditChainEntry | undefined = chain[name];
      if (entry === undefined) {
        continue;
      }
      for (const effect of entry.effects) {
        // The override is scoped under the direct parent, so the parent is
        // never the intermediate; a visited package is never walked twice.
        if (effect === directParent || visited.has(effect)) {
          continue;
        }
        visited.add(effect);
        const effectEntry: AuditChainEntry | undefined = chain[effect];
        if (effectEntry === undefined) {
          continue;
        }
        if (effectEntry.viaOnly && rangeHasUpperBound(effectEntry.range)) {
          return effect;
        }
        next.push(effect);
      }
    }
    frontier = next;
  }
  return undefined;
}

/** True when a vulnerable range caps versions from above ("<=1.10.2", "<7.23.2", ">=1.0.0 <2.0.0"). */
function rangeHasUpperBound(range: string): boolean {
  return range.includes("<");
}

/**
 * Reads the first upper bound of a vulnerable range: the digits that follow
 * the first "<", any whitespace and one optional "=". Returns the major the
 * range caps at, or null when no "<" is followed by digits. Plain string
 * code: the regex it replaces (/<\s*=?\s*(\d+)/) was flagged by SonarQube
 * S8786 for super-linear backtracking, and this scan gives the same major
 * for the same range.
 */
export function upperBoundMajor(range: string): number | null {
  for (let start = range.indexOf("<"); start !== -1; start = range.indexOf("<", start + 1)) {
    let i = start + 1;
    while (i < range.length && /\s/.test(range[i])) {
      i += 1;
    }
    if (range[i] === "=") {
      i += 1;
    }
    while (i < range.length && /\s/.test(range[i])) {
      i += 1;
    }
    let digits = "";
    while (i < range.length && range[i] >= "0" && range[i] <= "9") {
      digits += range[i];
      i += 1;
    }
    if (digits !== "") {
      return Number(digits);
    }
  }
  return null;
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