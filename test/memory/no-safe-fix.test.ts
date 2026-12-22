import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  readNoSafeFixEntries,
  rememberNoSafeFix,
  splitKnownNoSafeFix,
  type NoSafeFixEntry,
} from "../../src/memory/no-safe-fix.js";

/** The SHA-256 the module must store: the trimmed source line, hex. */
function hash(line: string): string {
  return createHash("sha256").update(line.trim()).digest("hex");
}

const MD5_LINE = '  var hash = crypto.createHash("md5");  ';

function entry(over: Partial<NoSafeFixEntry> = {}): NoSafeFixEntry {
  return {
    file: "lib/md5.js",
    rule: "javascript:S2137",
    lineHash: hash(MD5_LINE),
    reason: "no safe fix: MD5 is required by HTTP Digest authentication",
    nightId: "night-2026-12-19",
    ...over,
  };
}

describe("no-safe-fix memory", () => {
  const dirs: string[] = [];
  async function tempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }
  /** A patient checkout holding one file whose line 2 is MD5_LINE. */
  async function patient(): Promise<{ patientPath: string; stateDir: string }> {
    const root = await tempDir("lazarus-no-safe-fix-");
    const patientPath = path.join(root, "patient");
    await mkdir(path.join(patientPath, "lib"), { recursive: true });
    await writeFile(path.join(patientPath, "lib", "md5.js"), `var crypto = require("crypto");\n${MD5_LINE}\n`, "utf8");
    return { patientPath, stateDir: path.join(root, "state") };
  }
  afterAll(async () => {
    for (const dir of dirs) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("remembers a job's findings and recognises them again", async () => {
    const { patientPath, stateDir } = await patient();
    const job = { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] };
    const options = { nightId: "night-2026-12-19", patientPath, stateDir };
    expect(await rememberNoSafeFix(job, entry().reason, options)).toBe(1);
    const stored = JSON.parse(await readFile(path.join(stateDir, "no-safe-fix.json"), "utf8"));
    expect(stored).toEqual([entry()]);
    const split = await splitKnownNoSafeFix(
      [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }],
      { patientPath, stateDir },
    );
    expect(split.open).toEqual([]);
    expect(split.known).toEqual([entry()]);
    // The same file under another rule, or another file, stays open.
    const other = await splitKnownNoSafeFix(
      [
        { file: "lib/md5.js", rule: "javascript:S4426", line: 2 },
        { file: "lib/other.js", rule: "javascript:S2137", line: 1 },
      ],
      { patientPath, stateDir },
    );
    expect(other.known).toEqual([]);
    expect(other.open).toHaveLength(2);
  });

  it("stores the hash of the trimmed line: indentation never matters", async () => {
    const { patientPath, stateDir } = await patient();
    await rememberNoSafeFix(
      { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] },
      entry().reason,
      { nightId: "night-2026-12-19", patientPath, stateDir },
    );
    // The line regains trailing whitespace: still the same code, still known.
    await writeFile(path.join(patientPath, "lib", "md5.js"), `var crypto = require("crypto");\n${MD5_LINE} \n`, "utf8");
    const split = await splitKnownNoSafeFix([{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }], {
      patientPath,
      stateDir,
    });
    expect(split.known).toHaveLength(1);
    expect(split.open).toEqual([]);
  });

  it("a changed source line makes the finding open again", async () => {
    const { patientPath, stateDir } = await patient();
    const options = { patientPath, stateDir };
    await rememberNoSafeFix(
      { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] },
      entry().reason,
      { nightId: "night-2026-12-19", ...options },
    );
    await writeFile(path.join(patientPath, "lib", "md5.js"), "var crypto = require(\"crypto\");\nconst sha = crypto.createHash(\"sha256\");\n", "utf8");
    const split = await splitKnownNoSafeFix([{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }], options);
    expect(split.known).toEqual([]);
    expect(split.open).toEqual([{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }]);
    // The code returns to its old shape: the entry holds again.
    await writeFile(path.join(patientPath, "lib", "md5.js"), `var crypto = require("crypto");\n${MD5_LINE}\n`, "utf8");
    const again = await splitKnownNoSafeFix([{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }], options);
    expect(again.known).toHaveLength(1);
  });

  it("a missing or broken memory file means nothing is known", async () => {
    const { patientPath, stateDir } = await patient();
    const options = { patientPath, stateDir };
    const issues = [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }];
    // No file at all.
    expect(await splitKnownNoSafeFix(issues, options)).toEqual({ open: issues, known: [] });
    // Broken JSON, then a JSON value that is not a list.
    await mkdir(stateDir, { recursive: true });
    await writeFile(path.join(stateDir, "no-safe-fix.json"), "{ not json", "utf8");
    expect(await splitKnownNoSafeFix(issues, options)).toEqual({ open: issues, known: [] });
    await writeFile(path.join(stateDir, "no-safe-fix.json"), JSON.stringify({ entries: [] }), "utf8");
    expect(await splitKnownNoSafeFix(issues, options)).toEqual({ open: issues, known: [] });
    // A list with malformed entries: the well-formed one still counts.
    await writeFile(path.join(stateDir, "no-safe-fix.json"), JSON.stringify([entry(), null, "text", { file: 42 }]), "utf8");
    expect(await readNoSafeFixEntries(options)).toEqual([entry()]);
    const split = await splitKnownNoSafeFix(issues, options);
    expect(split.known).toEqual([entry()]);
    expect(split.open).toEqual([]);
  });

  it("never stores the same file, rule and line hash twice", async () => {
    const { patientPath, stateDir } = await patient();
    const job = { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] };
    const options = { nightId: "night-2026-12-19", patientPath, stateDir };
    await rememberNoSafeFix(job, "no safe fix: first refusal", options);
    // The same job again on a later night: one entry, updated to the newest night.
    expect(await rememberNoSafeFix(job, "no safe fix: again", { ...options, nightId: "night-2026-12-20" })).toBe(1);
    // One job carrying the same finding twice: still one entry.
    expect(
      await rememberNoSafeFix(
        { sonarIssues: [job.sonarIssues![0]!, job.sonarIssues![0]!] },
        "no safe fix: duplicated in one job",
        { ...options, nightId: "night-2026-12-21" },
      ),
    ).toBe(1);
    const stored = JSON.parse(await readFile(path.join(stateDir, "no-safe-fix.json"), "utf8"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      file: "lib/md5.js",
      rule: "javascript:S2137",
      lineHash: hash(MD5_LINE),
      reason: "no safe fix: duplicated in one job",
      nightId: "night-2026-12-21",
    });
    // The split dedupes too: two findings, one known entry.
    const split = await splitKnownNoSafeFix(
      [
        { file: "lib/md5.js", rule: "javascript:S2137", line: 2 },
        { file: "lib/md5.js", rule: "javascript:S2137", line: 2 },
      ],
      { patientPath, stateDir },
    );
    expect(split.open).toEqual([]);
    expect(split.known).toHaveLength(1);
  });

  it("never remembers a finding without a readable source line", async () => {
    const { patientPath, stateDir } = await patient();
    const options = { nightId: "night-2026-12-19", patientPath, stateDir };
    // No findings at all: nothing stored, no file written.
    expect(await rememberNoSafeFix({}, "no safe fix: nothing to remember", options)).toBe(0);
    expect(await rememberNoSafeFix({ sonarIssues: [] }, "no safe fix: nothing to remember", options)).toBe(0);
    // A finding without a line, a missing file, a line past the end.
    expect(
      await rememberNoSafeFix(
        {
          sonarIssues: [
            { file: "lib/md5.js", rule: "javascript:S2137", line: null },
            { file: "lib/gone.js", rule: "javascript:S2137", line: 1 },
            { file: "lib/md5.js", rule: "javascript:S2137", line: 99 },
          ],
        },
        "no safe fix: unreachable",
        options,
      ),
    ).toBe(0);
    await expect(readdir(stateDir)).rejects.toThrow();
    // With a memory that does hold a readable finding, none of the three
    // unreadable kinds is ever treated as known either.
    await rememberNoSafeFix(
      { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] },
      "no safe fix: readable after all",
      options,
    );
    const split = await splitKnownNoSafeFix(
      [
        { file: "lib/md5.js", rule: "javascript:S2137", line: 2 },
        { file: "lib/md5.js", rule: "javascript:S2137", line: null },
        { file: "lib/gone.js", rule: "javascript:S2137", line: 1 },
        { file: "lib/md5.js", rule: "javascript:S2137", line: 99 },
      ],
      { patientPath, stateDir },
    );
    expect(split.known).toEqual([entry({ reason: "no safe fix: readable after all" })]);
    expect(split.open).toHaveLength(3);
  });

  it("leaves no temporary file behind and writes the directory when needed", async () => {
    const { patientPath } = await patient();
    const stateDir = path.join(await tempDir("lazarus-no-safe-fix-state-"), "deep", "state");
    await rememberNoSafeFix(
      { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] },
      entry().reason,
      { nightId: "night-2026-12-19", patientPath, stateDir },
    );
    expect(await readdir(stateDir)).toEqual(["no-safe-fix.json"]);
  });

  it("reads LAZARUS_STATE_DIR when no state dir is given, and runs/state by default", async () => {
    const { patientPath } = await patient();
    const stateDir = await tempDir("lazarus-no-safe-fix-env-");
    const old = process.env.LAZARUS_STATE_DIR;
    try {
      process.env.LAZARUS_STATE_DIR = stateDir;
      await rememberNoSafeFix(
        { sonarIssues: [{ file: "lib/md5.js", rule: "javascript:S2137", line: 2 }] },
        entry().reason,
        { nightId: "night-2026-12-19", patientPath },
      );
      expect(await readNoSafeFixEntries()).toEqual([entry()]);
      // With the variable unset, the default runs/state applies; this repo has
      // no such file, so nothing is known there.
      delete process.env.LAZARUS_STATE_DIR;
      expect(await readNoSafeFixEntries()).toEqual([]);
      expect(await readNoSafeFixEntries({ stateDir })).toEqual([entry()]);
    } finally {
      if (old === undefined) delete process.env.LAZARUS_STATE_DIR;
      else process.env.LAZARUS_STATE_DIR = old;
    }
  });
});