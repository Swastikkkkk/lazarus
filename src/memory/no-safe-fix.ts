/**
 * The crew's memory of findings that have no safe fix.
 *
 * Every night the crew spends jobs and tickets on the same handful of
 * SonarQube findings (MD5 for HTTP Digest, SHA-1 for an OAuth body hash)
 * and correctly finds there is no safe fix again. This module remembers
 * each such finding so later plans can leave it alone.
 *
 * Backed by one JSON file, `no-safe-fix.json`, under the state directory
 * the lessons file uses (`LAZARUS_STATE_DIR`, else `runs/state`). One
 * entry per finding: the file, the rule, the hash of the source line the
 * finding points at, the reason, and the night that found it. The line
 * hash is what keeps the memory honest: an entry holds only while that
 * code is unchanged, so a finding whose line has since changed is open
 * again. A missing or broken file means nothing is known, never an error.
 * Only short reason text is ever stored: no secrets, no diffs, no file
 * contents.
 */

import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

/** One finding the crew remembers as having no safe fix. */
export interface NoSafeFixEntry {
  /** The file path relative to the patient's project root. */
  file: string;
  /** The SonarQube rule key, e.g. "javascript:S2137". */
  rule: string;
  /** The SHA-256 (hex) of the trimmed source line the finding points at. */
  lineHash: string;
  /** The short reason the Surgeon refused the fix. */
  reason: string;
  /** The night that found it, e.g. "night-2026-07-14". */
  nightId: string;
}

/** A finding the memory can match: where it sits and which rule it breaks. */
export interface NoSafeFixFinding {
  /** The file path relative to the patient's project root. */
  file: string;
  /** The SonarQube rule key. */
  rule: string;
  /** The line the finding points at, when the issue names one. */
  line: number | null;
}

/** The shape of a planned job the memory reads: its SonarQube findings. */
export interface SonarFindingsJob {
  sonarIssues?: readonly NoSafeFixFinding[];
}

export interface NoSafeFixOptions {
  /** Where no-safe-fix.json lives. Defaults to LAZARUS_STATE_DIR, else runs/state. */
  stateDir?: string;
}

export interface RememberNoSafeFixOptions extends NoSafeFixOptions {
  /** The night id the entries are stamped with. */
  nightId: string;
  /** The patient checkout root; the finding file paths resolve against it. */
  patientPath: string;
}

export interface SplitKnownNoSafeFixOptions extends NoSafeFixOptions {
  /** The patient checkout root; the finding file paths resolve against it. */
  patientPath: string;
}

const FILE_NAME = "no-safe-fix.json";
const DEFAULT_STATE_DIR = path.join("runs", "state");

function stateDirOf(options: NoSafeFixOptions): string {
  const configured = options.stateDir ?? (process.env.LAZARUS_STATE_DIR ?? "").trim();
  return configured === "" ? DEFAULT_STATE_DIR : configured;
}

function memoryPath(stateDir: string): string {
  return path.join(stateDir, FILE_NAME);
}

function entryKey(entry: Pick<NoSafeFixEntry, "file" | "rule" | "lineHash">): string {
  return `${entry.file}\u0000${entry.rule}\u0000${entry.lineHash}`;
}

function isEntry(value: unknown): value is NoSafeFixEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record.file === "string" &&
    typeof record.rule === "string" &&
    typeof record.lineHash === "string" &&
    typeof record.reason === "string" &&
    typeof record.nightId === "string"
  );
}

/**
 * Reads the remembered entries. A missing, unreadable or broken file means
 * nothing is known, never an error; entries whose shape is wrong are skipped.
 */
export async function readNoSafeFixEntries(options: NoSafeFixOptions = {}): Promise<NoSafeFixEntry[]> {
  let raw: string;
  try {
    raw = await fs.readFile(memoryPath(stateDirOf(options)), "utf8");
  } catch {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter(isEntry);
}

/** The SHA-256 (hex) of a source line, trimmed: indentation never matters. */
function lineHash(line: string): string {
  return createHash("sha256").update(line.trim()).digest("hex");
}

/** One patient file's content, or undefined when it cannot be read. */
async function readFileOrNull(patientPath: string, file: string): Promise<string | undefined> {
  try {
    return await fs.readFile(path.join(patientPath, file), "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Remembers the SonarQube findings a job ended `no_safe_fix` on, one entry
 * per finding whose source line could be read. The same file, rule and line
 * hash is stored once: a later night that refuses the same finding again
 * updates its reason and night id instead of adding a duplicate. Findings
 * without a line, or whose source line cannot be read, are never remembered.
 * Returns how many distinct findings this call stored.
 */
export async function rememberNoSafeFix(
  job: SonarFindingsJob,
  reason: string,
  options: RememberNoSafeFixOptions,
): Promise<number> {
  const findings = job.sonarIssues ?? [];
  if (findings.length === 0) {
    return 0;
  }
  const byKey = new Map<string, NoSafeFixEntry>(
    (await readNoSafeFixEntries(options)).map((entry) => [entryKey(entry), entry]),
  );
  const touched = new Set<string>();
  let stored = 0;
  for (const finding of findings) {
    if (finding.line === null) {
      continue;
    }
    const content = await readFileOrNull(options.patientPath, finding.file);
    if (content === undefined) {
      continue;
    }
    const sourceLine = content.split("\n")[finding.line - 1];
    if (sourceLine === undefined) {
      continue;
    }
    const hash = lineHash(sourceLine);
    const key = `${finding.file}\u0000${finding.rule}\u0000${hash}`;
    if (touched.has(key)) {
      continue;
    }
    touched.add(key);
    const existing = byKey.get(key);
    if (existing !== undefined) {
      existing.reason = reason;
      existing.nightId = options.nightId;
    } else {
      byKey.set(key, { file: finding.file, rule: finding.rule, lineHash: hash, reason, nightId: options.nightId });
    }
    stored += 1;
  }
  if (stored === 0) {
    return 0;
  }
  await writeNoSafeFixEntries([...byKey.values()], options);
  return stored;
}

/**
 * Splits findings into the ones the crew still has to look at (`open`) and
 * the ones it already knows have no safe fix (`known`). A finding is known
 * only when the memory holds an entry for its file, its rule, and the hash
 * of the source line it points at — an entry whose line has since changed
 * makes the finding open again. A missing or broken memory means nothing is
 * known. `open` carries the very objects that went in, in input order.
 */
export async function splitKnownNoSafeFix<T extends NoSafeFixFinding>(
  issues: readonly T[],
  options: SplitKnownNoSafeFixOptions,
): Promise<{ open: T[]; known: NoSafeFixEntry[] }> {
  const entries = await readNoSafeFixEntries(options);
  if (entries.length === 0) {
    return { open: [...issues], known: [] };
  }
  const byKey = new Map<string, NoSafeFixEntry>(entries.map((entry) => [entryKey(entry), entry]));
  const contentByFile = new Map<string, string | undefined>();
  const open: T[] = [];
  const known = new Map<string, NoSafeFixEntry>();
  for (const issue of issues) {
    const entry = await findEntry(issue, options.patientPath, byKey, contentByFile);
    if (entry === undefined) {
      open.push(issue);
    } else {
      known.set(entryKey(entry), entry);
    }
  }
  return { open, known: [...known.values()] };
}

/** The entry matching one finding's file, rule and current source line, or undefined. */
async function findEntry<T extends NoSafeFixFinding>(
  issue: T,
  patientPath: string,
  byKey: ReadonlyMap<string, NoSafeFixEntry>,
  contentByFile: Map<string, string | undefined>,
): Promise<NoSafeFixEntry | undefined> {
  if (issue.line === null) {
    return undefined;
  }
  if (!contentByFile.has(issue.file)) {
    contentByFile.set(issue.file, await readFileOrNull(patientPath, issue.file));
  }
  const content = contentByFile.get(issue.file);
  if (content === undefined) {
    return undefined;
  }
  const sourceLine = content.split("\n")[issue.line - 1];
  if (sourceLine === undefined) {
    return undefined;
  }
  return byKey.get(`${issue.file}\u0000${issue.rule}\u0000${lineHash(sourceLine)}`);
}

/** Writes the entries to a temporary file, then renames it over the real one. */
async function writeNoSafeFixEntries(entries: readonly NoSafeFixEntry[], options: NoSafeFixOptions): Promise<void> {
  const dir = stateDirOf(options);
  await fs.mkdir(dir, { recursive: true });
  const target = memoryPath(dir);
  const temporary = `${target}.${process.pid}.${Date.now()}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(entries, null, 2)}\n`, "utf8");
  await fs.rename(temporary, target);
}
