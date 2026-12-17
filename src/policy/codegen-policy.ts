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
  testCountsBefore: { passed: number | null; failed: number | null };
  testCountsAfter: { passed: number | null; failed: number | null };
}

export interface PolicyRuleResult {
  rule: string;
  ok: boolean;
  detail: string;
}

export type PolicyResult = PolicyRuleResult[];

const ALLOWED_PREFIXES = ["src/", "test/"] as const;
const ALLOWED_FILES = new Set(["package.json", "tsconfig.json", "vitest.config.ts"]);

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

function checkAllowedPaths(changedFiles: ChangedFile[]): PolicyRuleResult {
  for (const file of changedFiles) {
    if (ALLOWED_FILES.has(file.path)) {
      continue;
    }
    const allowed = ALLOWED_PREFIXES.some((prefix) => file.path.startsWith(prefix));
    if (!allowed) {
      return {
        rule: "allowed-paths",
        ok: false,
        detail: `File ${file.path} is outside allowed paths (src/, test/, package.json, tsconfig.json, vitest.config.ts)`,
      };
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
    checkAllowedPaths(input.changedFiles),
    checkNoSuppression(input.diff),
    checkNoExclusion(input.changedFiles, input.diff),
    checkNoSkippedTests(input.diff, input.testCountsBefore, input.testCountsAfter),
    checkNoSecrets(input.diff),
    checkNoAttribution(input.commitMessage),
    checkDiffBudget(input.diff),
  ];
}