/**
 * Codegen policy checks for Tirion job branches.
 * Runs after the Surgeon commits and before the Verifier.
 * Each rule returns a named result so the morning report can show it as proof.
 */

export interface ChangedFile {
  path: string;
  status: "added" | "modified" | "deleted";
}

export interface CodegenPolicyInput {
  changedFiles: ChangedFile[];
  diff: string;
  commitMessage: string;
  /** Files tracked in the patient at the job's base commit (git ls-tree -r --name-only on the base). */
  baseTrackedFiles: string[];
  /** Process env; LAZARUS_ALLOWED_PATHS (comma-separated prefixes) replaces the tracked-file rule when set. */
  env?: NodeJS.ProcessEnv;
  testCountsBefore: { passed: number | null; failed: number | null };
  testCountsAfter: { passed: number | null; failed: number | null };
}

export interface PolicyRuleResult {
  rule: string;
  ok: boolean;
  detail: string;
}

export type PolicyResult = PolicyRuleResult[];

const ALWAYS_DENIED_PREFIXES = [".github/", "node_modules/"];
const ROOT_PACKAGE_FILES = new Set(["package.json", "package-lock.json"]);

const SUPPRESSION_PATTERNS = [
  "NOSONAR",
  "eslint-disable",
  "@ts-ignore",
  "@ts-expect-error",
  "istanbul ignore",
  "v8 ignore",
  "// @coverage",
];

const EXCLUSION_CONFIG_FILES = new Set(["tsconfig.json", "vitest.config.ts", "sonar-project.properties"]);
const EXCLUSION_KEYS = ["exclude", "exclusions", "coverage.exclude"];

const SKIPPED_TEST_PATTERNS = [
  "it.skip",
  "describe.skip",
  "test.skip",
  ".only",
  "xit(",
  "xdescribe(",
];

const SECRET_PATTERNS = [
  "nvapi-",
  "ghp_",
  "github_pat_",
  "AKIA",
  "-----BEGIN",
];

const ATTRIBUTION_PATTERNS = [
  "Co-Authored-By",
  "Generated with",
  "Claude",
];

const MAX_DIFF_LINES = 400;

/** The directory part of a path with its trailing slash, or "" for a root file. */
function directoryOf(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? "" : filePath.slice(0, slash + 1);
}

/** Why the file is rejected, or null when it is allowed. */
function allowedPathDenial(file: ChangedFile, baseTrackedFiles: string[], prefixes: string[] | null): string | null {
  for (const prefix of ALWAYS_DENIED_PREFIXES) {
    if (file.path.startsWith(prefix)) {
      return `${prefix} is always off-limits`;
    }
  }
  if (file.path.includes("..")) {
    return "the path contains ..";
  }
  const trackedAtBase = baseTrackedFiles.includes(file.path);
  if (!trackedAtBase && !file.path.includes("/") && file.path.startsWith(".")) {
    return "new dot-files at the repo root are scratch files";
  }
  if (prefixes !== null) {
    return prefixes.some((prefix) => file.path.startsWith(prefix))
      ? null
      : "it is outside the LAZARUS_ALLOWED_PATHS prefixes";
  }
  if (trackedAtBase || ROOT_PACKAGE_FILES.has(file.path)) {
    return null;
  }
  return baseTrackedFiles.some((tracked) => tracked.startsWith(directoryOf(file.path)))
    ? null
    : "it is not tracked at the base and its directory holds no tracked files";
}

function checkAllowedPaths(input: CodegenPolicyInput): PolicyRuleResult {
  const raw = input.env?.LAZARUS_ALLOWED_PATHS;
  const parsed = raw === undefined ? [] : raw.split(",").map((prefix) => prefix.trim()).filter((prefix) => prefix !== "");
  const prefixes = parsed.length > 0 ? parsed : null;
  for (const file of input.changedFiles) {
    const denial = allowedPathDenial(file, input.baseTrackedFiles, prefixes);
    if (denial !== null) {
      return { rule: "allowed-paths", ok: false, detail: `File ${file.path} breaks allowed-paths: ${denial}.` };
    }
  }
  return { rule: "allowed-paths", ok: true, detail: "All changed files are within allowed paths" };
}

function checkNoSuppression(diff: string): PolicyRuleResult {
  const addedLines = diff
    .split("\n")
    .filter((line) => line.startsWith("+"))
    .map((line) => line.slice(1));

  for (const line of addedLines) {
    for (const pattern of SUPPRESSION_PATTERNS) {
      if (line.includes(pattern)) {
        return {
          rule: "no-suppression",
          ok: false,
          detail: `Added line contains suppression pattern "${pattern}": ${line.trim()}`,
        };
      }
    }
  }
  return { rule: "no-suppression", ok: true, detail: "No new suppression patterns found" };
}

function checkNoExclusion(changedFiles: ChangedFile[], diff: string): PolicyRuleResult {
  for (const file of changedFiles) {
    if (!EXCLUSION_CONFIG_FILES.has(file.path)) {
      continue;
    }
    const addedLines = diff
      .split("\n")
      .filter((line) => line.startsWith("+"))
      .map((line) => line.slice(1));

    for (const line of addedLines) {
      // Special case: vitest.config.ts with coverage.exclude
      if (file.path === "vitest.config.ts" && line.includes("coverage:") && line.includes("exclude")) {
        return {
          rule: "no-exclusion",
          ok: false,
          detail: `Added line in ${file.path} adds exclusion key "coverage.exclude": ${line.trim()}`,
        };
      }
      for (const key of EXCLUSION_KEYS) {
        if (line.includes(key)) {
          return {
            rule: "no-exclusion",
            ok: false,
            detail: `Added line in ${file.path} adds exclusion key "${key}": ${line.trim()}`,
          };
        }
      }
    }
  }
  return { rule: "no-exclusion", ok: true, detail: "No new exclusion entries found" };
}

function checkNoSkippedTests(diff: string, testCountsBefore: CodegenPolicyInput["testCountsBefore"], testCountsAfter: CodegenPolicyInput["testCountsAfter"]): PolicyRuleResult {
  const addedLines = diff
    .split("\n")
    .filter((line) => line.startsWith("+"))
    .map((line) => line.slice(1));

  for (const line of addedLines) {
    for (const pattern of SKIPPED_TEST_PATTERNS) {
      if (line.includes(pattern)) {
        return {
          rule: "no-skipped-tests",
          ok: false,
          detail: `Added line contains skipped test pattern "${pattern}": ${line.trim()}`,
        };
      }
    }
  }

  const beforePassed = testCountsBefore.passed ?? 0;
  const afterPassed = testCountsAfter.passed ?? 0;
  if (afterPassed < beforePassed) {
    return {
      rule: "no-skipped-tests",
      ok: false,
      detail: `Test count dropped from ${beforePassed} to ${afterPassed} passing tests`,
    };
  }

  return { rule: "no-skipped-tests", ok: true, detail: "No skipped tests and test count did not decrease" };
}

function checkNoSecrets(diff: string): PolicyRuleResult {
  const addedLines = diff
    .split("\n")
    .filter((line) => line.startsWith("+"))
    .map((line) => line.slice(1));

  for (const line of addedLines) {
    for (const pattern of SECRET_PATTERNS) {
      if (line.includes(pattern)) {
        return {
          rule: "no-secrets",
          ok: false,
          detail: `Added line contains secret pattern "${pattern}": ${line.trim()}`,
        };
      }
    }
  }
  return { rule: "no-secrets", ok: true, detail: "No secret patterns found" };
}

function checkNoAttribution(commitMessage: string): PolicyRuleResult {
  for (const pattern of ATTRIBUTION_PATTERNS) {
    if (commitMessage.includes(pattern)) {
      return {
        rule: "no-attribution",
        ok: false,
        detail: `Commit message contains attribution pattern "${pattern}"`,
      };
    }
  }
  return { rule: "no-attribution", ok: true, detail: "No AI attribution in commit message" };
}

function checkDiffBudget(diff: string): PolicyRuleResult {
  const changedLines = diff.split("\n").filter((line) => line.startsWith("+") || line.startsWith("-")).length;
  if (changedLines > MAX_DIFF_LINES) {
    return {
      rule: "diff-budget",
      ok: false,
      detail: `Diff has ${changedLines} changed lines, exceeding budget of ${MAX_DIFF_LINES}`,
    };
  }
  return { rule: "diff-budget", ok: true, detail: `Diff has ${changedLines} changed lines, within budget of ${MAX_DIFF_LINES}` };
}

export function checkCodegenPolicy(input: CodegenPolicyInput): PolicyResult {
  return [
    checkAllowedPaths(input),
    checkNoSuppression(input.diff),
    checkNoExclusion(input.changedFiles, input.diff),
    checkNoSkippedTests(input.diff, input.testCountsBefore, input.testCountsAfter),
    checkNoSecrets(input.diff),
    checkNoAttribution(input.commitMessage),
    checkDiffBudget(input.diff),
  ];
}