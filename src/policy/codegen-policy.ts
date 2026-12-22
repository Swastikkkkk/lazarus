/**
 * Codegen policy checks for Tirion job branches.
 * Runs after the Surgeon commits and before the Verifier.
 * Each rule returns a named result so the morning report can show it as proof.
 */

import type { Concern } from "../agents/planner.js";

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
  /** The concern of the job under check; only smells and bugs jobs are held to the test-expectation rule. */
  jobConcern?: Concern;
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

const EXCLUSION_CONFIG_FILES = new Set([
  "tsconfig.json",
  "vitest.config.ts",
  "sonar-project.properties",
  ".sonarcloud.properties",
  "package.json",
  ".nycrc",
  ".nycrc.json",
  ".nycrc.yml",
  ".eslintignore",
  "codecov.yml",
]);

const EXCLUSION_KEYS = ["exclude", "exclusions", "coverage.exclude"];

const PACKAGE_JSON_EXCLUSION_KEYS = [
  "exclude",
  "exclusions",
  "ignore",
  "coveragePathIgnorePatterns",
  "testPathIgnorePatterns",
  "skip",
];

const PACKAGE_JSON_CONFIG_BLOCKS = ["nyc", "jest", "standard", "eslintConfig"];

const SKIPPED_TEST_PATTERNS = [
  "it.skip",
  "describe.skip",
  "test.skip",
  ".only",
  "xit(",
  "xdescribe(",
  "t.skip(",
  "test.skip(",
  "{ skip: true }",
  "skip: true",
  "t.todo(",
  "test.only(",
  "tape.only(",
];

/** Token patterns that are secrets in every file, test files included. */
const SECRET_TOKEN_PATTERNS = [
  "nvapi-",
  "ghp_",
  "github_pat_",
  "AKIA",
];

/** The marker every PEM header line carries. */
const PEM_HEADER_MARKER = "-----BEGIN";

/** PEM labels that are public by nature and never a secret (night 143). */
const PUBLIC_PEM_LABELS = new Set([
  "CERTIFICATE",
  "TRUSTED CERTIFICATE",
  "CERTIFICATE REQUEST",
  "NEW CERTIFICATE REQUEST",
  "X509 CRL",
  "PUBLIC KEY",
]);

/** The dashes that close a PEM header, e.g. the "-----" of "-----BEGIN KEY-----". */
const PEM_CLOSER = "-----";

/** The tail that marks a private key header, as in "-----BEGIN RSA PRIVATE KEY-----". */
const PRIVATE_KEY_TAIL = "PRIVATE KEY-----";

/** How many characters of a PEM header the rejection detail may print. */
const MAX_PRINTED_PEM_HEADER = 60;

const ATTRIBUTION_PATTERNS = [
  "Co-Authored-By",
  "Generated with",
  "Claude",
];

const MAX_DIFF_LINES = 400;

/** The scanner's scratch folder; its leftovers are not the Surgeon's doing. */
const SCANNER_WORK_PREFIX = ".scannerwork/";

/** File-name endings that mark a test file. */
const TEST_FILE_SUFFIXES = [".test.js", ".spec.js"];

/** The directory part of a path with its trailing slash, or "" for a root file. */
function directoryOf(filePath: string): string {
  const slash = filePath.lastIndexOf("/");
  return slash === -1 ? "" : filePath.slice(0, slash + 1);
}

/** Why the file is rejected, or null when it is allowed. */
function allowedPathDenial(file: ChangedFile, baseTrackedFiles: string[], prefixes: string[] | null): string | null {
  if (file.path.startsWith(SCANNER_WORK_PREFIX)) {
    // SonarQube scanner leftovers (night-50546059890 J09): untracked files the
    // gate's own scan left behind must not reject the job.
    return null;
  }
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
  // Parse diff into per-file added lines
  const addedLinesByFile = new Map<string, string[]>();
  let currentFile = "";
  let hasFileHeaders = false;
  for (const rawLine of diff.split("\n")) {
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      hasFileHeaders = true;
      continue;
    }
    if (rawLine.startsWith("--- a/")) {
      currentFile = "";
      continue;
    }
    if (currentFile && rawLine.startsWith("+")) {
      const line = rawLine.slice(1);
      if (!addedLinesByFile.has(currentFile)) {
        addedLinesByFile.set(currentFile, []);
      }
      addedLinesByFile.get(currentFile)!.push(line);
    }
  }

  // Fallback: if diff doesn't have +++ b/ headers, assume all added lines apply to the first changed config file
  if (!hasFileHeaders) {
    const addedLines = diff
      .split("\n")
      .filter((line) => line.startsWith("+"))
      .map((line) => line.slice(1));
    for (const file of changedFiles) {
      if (EXCLUSION_CONFIG_FILES.has(file.path)) {
        addedLinesByFile.set(file.path, addedLines);
        break;
      }
    }
  }

  for (const file of changedFiles) {
    if (!EXCLUSION_CONFIG_FILES.has(file.path)) {
      continue;
    }
    const addedLines = addedLinesByFile.get(file.path) ?? [];

    for (const line of addedLines) {
      // sonar-project.properties and .sonarcloud.properties: any line starting with "sonar."
      if ((file.path === "sonar-project.properties" || file.path === ".sonarcloud.properties") && line.trimStart().startsWith("sonar.")) {
        return {
          rule: "no-exclusion",
          ok: false,
          detail: `Added line in ${file.path} adds sonar property: ${line.trim()}`,
        };
      }

      // package.json: exclusion keys or config block changes
      if (file.path === "package.json") {
        // Track whether we're inside a dependency block (dependencies, devDependencies, etc.)
        // We need to check if the exclusion key appears at the top level, not nested.
        // The diff doesn't give us full context, so we use a heuristic:
        // - Match only if the key appears at the start of a line (after whitespace) as a JSON key
        //   followed by a colon, like "exclude": or "exclusions":
        // - This avoids matching dependency names like "test-exclude" inside overrides
        for (const key of PACKAGE_JSON_EXCLUSION_KEYS) {
          // Match "key": at the start of the line (after optional whitespace)
          const topLevelKeyRegex = new RegExp(`^\\s*"${key}"\\s*:`);
          if (topLevelKeyRegex.test(line)) {
            return {
              rule: "no-exclusion",
              ok: false,
              detail: `Added line in ${file.path} adds exclusion key "${key}": ${line.trim()}`,
            };
          }
        }
        for (const block of PACKAGE_JSON_CONFIG_BLOCKS) {
          // Match config block keys at top level only
          const topLevelBlockRegex = new RegExp(`^\\s*"${block}"\\s*:`);
          if (topLevelBlockRegex.test(line)) {
            // Allow dependency version entries like "nyc": "^15.1.0", "standard": "~17.0.0", "jest": "29.x"
            const versionEntryRegex = new RegExp(`^\\s*"${block}"\\s*:\\s*"[~^>==]?[0-9x*][^"]*"\\s*,?\\s*$`);
            if (versionEntryRegex.test(line)) {
              continue;
            }
            return {
              rule: "no-exclusion",
              ok: false,
              detail: `Added line in ${file.path} changes config block "${block}": ${line.trim()}`,
            };
          }
        }
      }

      // .nycrc, .nycrc.json, .nycrc.yml, .eslintignore, codecov.yml: any exclude or ignore entry
      if ([".nycrc", ".nycrc.json", ".nycrc.yml", ".eslintignore", "codecov.yml"].includes(file.path)) {
        const trimmed = line.trim();
        if (file.path === ".eslintignore") {
          // In .eslintignore, any non-comment line is an ignore pattern
          if (trimmed !== "" && !trimmed.startsWith("#")) {
            return {
              rule: "no-exclusion",
              ok: false,
              detail: `Added line in ${file.path} adds ignore pattern: ${trimmed}`,
            };
          }
        } else if (line.includes("exclude") || line.includes("ignore")) {
          return {
            rule: "no-exclusion",
            ok: false,
            detail: `Added line in ${file.path} adds exclude/ignore entry: ${line.trim()}`,
          };
        }
      }

      // vitest.config.ts: coverage.exclude (existing special case)
      if (file.path === "vitest.config.ts" && line.includes("coverage:") && line.includes("exclude")) {
        return {
          rule: "no-exclusion",
          ok: false,
          detail: `Added line in ${file.path} adds exclusion key "coverage.exclude": ${line.trim()}`,
        };
      }

      // tsconfig.json and others: existing EXCLUSION_KEYS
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

function checkNoSkippedTests(diff: string, testCountsBefore: CodegenPolicyInput["testCountsBefore"], testCountsAfter: CodegenPolicyInput["testCountsAfter"], changedFiles: ChangedFile[]): PolicyRuleResult {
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

  // Reject deletion of test files under test/ or tests/
  for (const file of changedFiles) {
    if (file.status === "deleted" && (file.path.startsWith("test/") || file.path.startsWith("tests/"))) {
      return {
        rule: "no-skipped-tests",
        ok: false,
        detail: `Test file deleted: ${file.path}`,
      };
    }
  }

  return { rule: "no-skipped-tests", ok: true, detail: "No skipped tests, test count did not decrease, and no test files deleted" };
}

/** The patient's test paths from LAZARUS_SONAR_TESTS (comma-separated), or none. */
function sonarTestPaths(env: NodeJS.ProcessEnv | undefined): string[] {
  const raw = env?.LAZARUS_SONAR_TESTS;
  if (raw === undefined) {
    return [];
  }
  return raw.split(",").map((path) => path.trim()).filter((path) => path !== "");
}

/**
 * True when the path is a test file: under a LAZARUS_SONAR_TESTS path when
 * one is set, under a test/ or tests/ directory, or a *.test.js / *.spec.js
 * name (night-50546059890 J13).
 */
function isTestFilePath(filePath: string, testPaths: string[]): boolean {
  for (const testPath of testPaths) {
    const directory = testPath.endsWith("/") ? testPath : `${testPath}/`;
    if (filePath.startsWith(directory)) {
      return true;
    }
  }
  if (filePath.startsWith("test/") || filePath.startsWith("tests/")) {
    return true;
  }
  if (filePath.includes("/test/") || filePath.includes("/tests/")) {
    return true;
  }
  return TEST_FILE_SUFFIXES.some((suffix) => filePath.endsWith(suffix));
}

/**
 * Counts the lines a unified diff removes from each file. Lines removed from
 * a file the diff deletes count against the old path (`--- a/`).
 */
function removedLinesByFile(diff: string): Map<string, number> {
  const counts = new Map<string, number>();
  let oldPath = "";
  let currentFile = "";
  for (const rawLine of diff.split("\n")) {
    if (rawLine.startsWith("--- a/")) {
      oldPath = rawLine.slice(6);
      currentFile = "";
      continue;
    }
    if (rawLine.startsWith("+++ b/")) {
      currentFile = rawLine.slice(6);
      continue;
    }
    if (rawLine.startsWith("+++ /dev/null")) {
      // A file the diff deletes: its removed lines belong to the old path.
      currentFile = oldPath;
      continue;
    }
    if (currentFile !== "" && rawLine.startsWith("-")) {
      counts.set(currentFile, (counts.get(currentFile) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * Smells and bugs jobs must not rewrite the patient's tests to match their
 * new behaviour (night-50546059890 J13): a diff that removes or changes an
 * existing line in a test file is rejected. Adding new test lines stays
 * allowed. Security, deps, build and tests jobs keep today's behaviour.
 */
function checkTestExpectationChanged(input: CodegenPolicyInput): PolicyRuleResult {
  if (input.jobConcern !== "smells" && input.jobConcern !== "bugs") {
    return { rule: "test-expectation-changed", ok: true, detail: "Only smells and bugs jobs are checked for changed test expectations" };
  }
  const testPaths = sonarTestPaths(input.env);
  for (const [file, removed] of removedLinesByFile(input.diff)) {
    if (removed > 0 && isTestFilePath(file, testPaths)) {
      return { rule: "test-expectation-changed", ok: false, detail: file };
    }
  }
  return { rule: "test-expectation-changed", ok: true, detail: "No existing test file lines were removed or changed" };
}

/** One file section of a unified diff, as far as the secret check needs it. */
interface DiffSecretSection {
  /** The b/ path, the old path when the file is deleted, or "unknown file". */
  path: string;
  /** True when a "--- a/" or "--- /dev/null" header opened the section, so the old side is known. */
  hadOldHeader: boolean;
  /** True when the old side is /dev/null, so the file is new. */
  oldSideMissing: boolean;
  addedLines: string[];
  /** True when the section removes a "-----BEGIN ... PRIVATE KEY-----" header line. */
  removedPrivateKeyHeader: boolean;
}

/** True when the line opens the old side of a file header: "--- a/" or "--- /dev/null". */
function opensOldHeader(rawLine: string): boolean {
  return rawLine.startsWith("--- a/") || rawLine.startsWith("--- /dev/null");
}

/** True when the line opens the new side of a file header: "+++ b/" or "+++ /dev/null". */
function opensNewHeader(rawLine: string): boolean {
  return rawLine.startsWith("+++ b/") || rawLine.startsWith("+++ /dev/null");
}

/** A fresh per-file section of a diff. */
function newSecretSection(path: string, hadOldHeader: boolean, oldSideMissing: boolean): DiffSecretSection {
  return { path, hadOldHeader, oldSideMissing, addedLines: [], removedPrivateKeyHeader: false };
}

/**
 * The label of the PEM header that starts at `start`, or null when the header
 * is malformed: no space after "-----BEGIN", or no closing "-----" on the line.
 */
function pemLabelAt(line: string, start: number): string | null {
  const labelStart = start + PEM_HEADER_MARKER.length;
  if (!line.startsWith(" ", labelStart)) {
    return null;
  }
  const closing = line.indexOf(PEM_CLOSER, labelStart + 1);
  if (closing === -1) {
    return null;
  }
  return line.slice(labelStart + 1, closing);
}

/**
 * The first PEM header on the line that is not public by nature, from
 * "-----BEGIN" to its closing "-----", cut to 60 characters so a key written
 * on one line cannot reach the log through the detail. Every "-----BEGIN" on
 * the line is judged on its own; null when each one is public, or the line
 * carries no "-----BEGIN" at all.
 */
function offendingPemHeader(line: string): string | null {
  let index = line.indexOf(PEM_HEADER_MARKER);
  while (index !== -1) {
    const label = pemLabelAt(line, index);
    if (label === null || !PUBLIC_PEM_LABELS.has(label)) {
      const closing = line.indexOf(PEM_CLOSER, index + PEM_HEADER_MARKER.length);
      const headerEnd = closing === -1 ? index + PEM_HEADER_MARKER.length : closing + PEM_CLOSER.length;
      return line.slice(index, headerEnd).slice(0, MAX_PRINTED_PEM_HEADER);
    }
    index = line.indexOf(PEM_HEADER_MARKER, index + PEM_HEADER_MARKER.length);
  }
  return null;
}

/** True when a removed line carried a private key PEM header, so the key was already published. */
function isPrivateKeyHeaderLine(content: string): boolean {
  const begin = content.indexOf("-----BEGIN ");
  return begin !== -1 && content.indexOf(PRIVATE_KEY_TAIL, begin + "-----BEGIN ".length) !== -1;
}

/**
 * Splits a unified diff into per-file sections. Structure is read by shape:
 * "diff --git " starts a new file, "--- " and "+++ " headers count only before
 * the first "@@" of that file, and inside a hunk "+++ ..." is an added line and
 * "--- ..." a removed line, so content cannot fake a file header. A "--- " line
 * directly followed by a "+++ " line and then "@@" starts a new file even
 * inside a hunk, so diffs without "diff --git" lines keep working. A diff with
 * no "@@" line anywhere is read the old way by legacyDiffSecretSections.
 */
function diffSecretSections(diff: string): DiffSecretSection[] {
  const lines = diff.split("\n");
  if (!lines.some((line) => line.startsWith("@@"))) {
    return legacyDiffSecretSections(lines);
  }
  // Two sentinel lines so the pair check below never runs off the end.
  const paddedLines = [...lines, "", ""];
  const sections: DiffSecretSection[] = [];
  let current: DiffSecretSection | null = null;
  let inHunk = false;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (rawLine.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (opensOldHeader(rawLine)) {
      const pairFollows = opensNewHeader(paddedLines[i + 1]) && paddedLines[i + 2].startsWith("@@");
      if (!inHunk || pairFollows) {
        current = newSecretSection(
          rawLine.startsWith("--- a/") ? rawLine.slice(6) : "",
          true,
          rawLine.startsWith("--- /dev/null"),
        );
        sections.push(current);
        if (pairFollows) {
          if (paddedLines[i + 1].startsWith("+++ b/")) {
            current.path = paddedLines[i + 1].slice(6);
          }
          i += 1; // the new-side header belongs to this file, not to the hunk
        }
        continue;
      }
    }
    if (!inHunk && opensNewHeader(rawLine)) {
      if (current === null) {
        current = newSecretSection(rawLine.startsWith("+++ b/") ? rawLine.slice(6) : "", false, false);
        sections.push(current);
      } else if (rawLine.startsWith("+++ b/")) {
        current.path = rawLine.slice(6);
      }
      continue;
    }
    if (rawLine.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (rawLine.startsWith("+")) {
      if (current === null) {
        current = newSecretSection("unknown file", false, false);
        sections.push(current);
      }
      current.addedLines.push(rawLine.slice(1));
      continue;
    }
    if (rawLine.startsWith("-")) {
      if (current === null) {
        current = newSecretSection("unknown file", false, false);
        sections.push(current);
      }
      if (isPrivateKeyHeaderLine(rawLine.slice(1))) {
        current.removedPrivateKeyHeader = true;
      }
    }
  }
  return sections;
}

/** Reads a diff with no "@@" line the old way: headers may appear anywhere. */
function legacyDiffSecretSections(lines: string[]): DiffSecretSection[] {
  const sections: DiffSecretSection[] = [];
  let current: DiffSecretSection | null = null;
  for (const rawLine of lines) {
    if (opensOldHeader(rawLine)) {
      current = newSecretSection(
        rawLine.startsWith("--- a/") ? rawLine.slice(6) : "",
        true,
        rawLine.startsWith("--- /dev/null"),
      );
      sections.push(current);
      continue;
    }
    if (opensNewHeader(rawLine)) {
      if (current === null) {
        current = newSecretSection(rawLine.startsWith("+++ b/") ? rawLine.slice(6) : "", false, false);
        sections.push(current);
      } else if (rawLine.startsWith("+++ b/")) {
        current.path = rawLine.slice(6);
      }
      continue;
    }
    if (rawLine.startsWith("+")) {
      if (current === null) {
        current = newSecretSection("unknown file", false, false);
        sections.push(current);
      }
      current.addedLines.push(rawLine.slice(1));
      continue;
    }
    if (rawLine.startsWith("-")) {
      if (current === null) {
        current = newSecretSection("unknown file", false, false);
        sections.push(current);
      }
      if (isPrivateKeyHeaderLine(rawLine.slice(1))) {
        current.removedPrivateKeyHeader = true;
      }
    }
  }
  return sections;
}

function checkNoSecrets(input: CodegenPolicyInput): PolicyRuleResult {
  const testPaths = sonarTestPaths(input.env);
  const replacedFixtureFiles: string[] = [];
  for (const section of diffSecretSections(input.diff)) {
    const markedAdded = input.changedFiles.some((file) => file.path === section.path && file.status === "added");
    for (const line of section.addedLines) {
      for (const pattern of SECRET_TOKEN_PATTERNS) {
        if (line.includes(pattern)) {
          // Never echo the line: the token itself could land in a log.
          return {
            rule: "no-secrets",
            ok: false,
            detail: `Added line in ${section.path} contains secret pattern "${pattern}"`,
          };
        }
      }
      const offending = offendingPemHeader(line);
      if (offending === null) {
        continue;
      }
      if (
        section.hadOldHeader &&
        !section.oldSideMissing &&
        !markedAdded &&
        section.removedPrivateKeyHeader &&
        isTestFilePath(section.path, testPaths)
      ) {
        // A published fixture key replaced by another fixture key in an existing test file.
        if (!replacedFixtureFiles.includes(section.path)) {
          replacedFixtureFiles.push(section.path);
        }
        continue;
      }
      // Only the header itself is printed, cut short, so a key written on one
      // line cannot reach the log through the detail.
      return {
        rule: "no-secrets",
        ok: false,
        detail: `Added line in ${section.path} contains secret pattern "${PEM_HEADER_MARKER}": ${offending}`,
      };
    }
  }
  if (replacedFixtureFiles.length > 0) {
    return { rule: "no-secrets", ok: true, detail: `Replaced fixture keys in ${replacedFixtureFiles.join(", ")}` };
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
    checkNoSkippedTests(input.diff, input.testCountsBefore, input.testCountsAfter, input.changedFiles),
    checkTestExpectationChanged(input),
    checkNoSecrets(input),
    checkNoAttribution(input.commitMessage),
    checkDiffBudget(input.diff),
  ];
}