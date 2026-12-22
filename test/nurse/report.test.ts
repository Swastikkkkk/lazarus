import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckpointStore } from "../../src/state/checkpoint-store.js";
import { readLessons } from "../../src/memory/lessons.js";
import { latestRunStamp, reportDate, writeMorningReport } from "../../src/nurse/morning.js";
import { runReportCli } from "../../src/cli-report.js";
import { buildMorningModel } from "../../src/nurse/chart.js";
import { parseNightEvents } from "../../src/nurse/events.js";
import { AFTER_VITALS, BEFORE_VITALS, line, NIGHT_START, nightJsonl, nurseEnv, sessionStoreJson } from "./fixtures.js";
import { toRelativeLink } from "../../src/nurse/markdown.js";

let tmpDir: string;
let oldOmegaHome: string | undefined;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-nurse-"));
  oldOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega");
});

afterEach(async () => {
  if (oldOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = oldOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/** Writes one night's files into a temp runs directory, checkpoint state included. */
async function seedNight(options: { runsDir?: string; withFinish?: boolean; secondRun?: boolean } = {}): Promise<{
  runsDir: string;
  jsonlPath: string;
}> {
  const runsDir = options.runsDir ?? path.join(tmpDir, "runs");
  await fs.mkdir(runsDir, { recursive: true });
  const jsonlPath = path.join(runsDir, "2026-12-19T21-04-11Z.jsonl");
  await fs.writeFile(jsonlPath, nightJsonl({ withFinish: options.withFinish }), "utf8");
  if (options.secondRun === true) {
    await fs.writeFile(
      path.join(runsDir, "2026-12-19T23-30-00Z.jsonl"),
      `${line("2026-12-19T23:30:00.000Z", "night", "night.started", { detail: { runId: "night-2026-12-19" } })}\n`,
      "utf8",
    );
  }
  // The checkpoint state: J04 merged, its merge event lost to a crash.
  const store = await CheckpointStore.open({
    statePath: path.join(runsDir, "state", "night.json"),
    runId: "night-2026-12-19",
    onRecoveryIssue: () => {},
  });
  await store.markStep("night", "J04", "done", "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b", {
    status: "merged",
    attempt: 1,
    commitSha: "9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b",
  });
  await store.save();
  await fs.mkdir(path.join(runsDir, "state"), { recursive: true });
  await fs.writeFile(path.join(runsDir, "state", "tirion-sessions.json"), sessionStoreJson(), "utf8");
  return { runsDir, jsonlPath };
}

describe("writeMorningReport", () => {
  it("writes both morning files named after the UTC date of the night start", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    expect(result.date).toBe("2026-12-19");
    expect(result.markdownPath).toBe(path.join(tmpDir, "reports", "morning-2026-12-19.md"));
    expect(result.htmlPath).toBe(path.join(tmpDir, "reports", "morning-2026-12-19.html"));
    await expect(fs.readFile(result.markdownPath, "utf8")).resolves.toContain("# Morning report: request");
    await expect(fs.readFile(result.htmlPath, "utf8")).resolves.toContain("<!doctype html>");
  });

  it("charts the latest night by default and an asked-for night by stamp", async () => {
    const { runsDir } = await seedNight({ secondRun: true });
    const latest = await latestRunStamp(runsDir);
    expect(latest).toBe("2026-12-19T23-30-00Z");
    const earlier = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
      runStamp: "2026-12-19T21-04-11Z",
    });
    expect(earlier.runStamp).toBe("2026-12-19T21-04-11Z");
    const model = earlier.model;
    expect(model.restarts).toBe(2);
  });

  it("fails clearly when there is no night to chart", async () => {
    await expect(writeMorningReport({ env: nurseEnv(), runsDir: path.join(tmpDir, "empty") })).rejects.toThrow(
      /no night log found/,
    );
  });

  it("derives the report date from the first event, falling back to the stamp", () => {
    const events = parseNightEvents(nightJsonl());
    expect(reportDate(events, "2026-12-19T21-04-11Z")).toBe("2026-12-19");
    expect(reportDate([], "2026-12-19T21-04-11Z")).toBe("2026-12-19");
    expect(reportDate([], "garbage")).toBe("unknown-date");
  });

  it("keeps the report sections in the chart's fixed order, complications listed first among the problems", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    const position = (section: string) => report.indexOf(section);
    const sections = ["## Shift", "## Vitals before and after", "## Timeline", "## Treatment log", "## Complications", "## What failed", "## Needs a doctor"];
    for (let index = 1; index < sections.length; index++) {
      expect(position(sections[index]!)).toBeGreaterThan(position(sections[index - 1]!));
    }
    expect(position("## Complications")).toBeLessThan(position("## What failed"));
    expect(position("## Complications")).toBeLessThan(position("## Needs a doctor"));
    // jsonlPath is an absolute path outside the repo, so toRelativeLink returns null (no link)
    // Only the filename is printed
    expect(report).toContain("- Chart source: 2026-12-19T21-04-11Z.jsonl");
  });

  it("logs the shift: admitted, discharged, hours on shift, restarts survived", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain(`- Admitted: ${NIGHT_START}`);
    expect(report).toContain("- Discharged: 2026-12-19T21:04:31.532Z");
    // jsonlPath is an absolute path outside the repo, so toRelativeLink returns null (no link)
    expect(report).toContain("- Hours on shift: [0]()");
    expect(report).toContain("- Restarts survived: [2]()");
  });

  it("records the treatment log with commit, session and gate proofs", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain(
      "[5f1a2b3c4d](https://github.com/Swastikkkkk/request/commit/5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90)",
    );
    expect(report).toContain("[sess-1J01-retry]()");
    expect(report).toContain(
      "gate [OK](https://sonarcloud.io/dashboard?id=Swastikkkkk_request&branch=lazarus%2Fjob-J01)",
    );
    // J04 merged but its merge event was lost: the checkpoint state proves it.
    expect(report).toContain("J04");
    expect(report).toContain(
      "[9a8b7c6d5e](https://github.com/Swastikkkkk/request/commit/9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d3e2f1a0b)",
    );
  });

  it("lists complications before what failed and needs a doctor, and states failures plainly", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("rejected fix: J02 was rejected at verification: tests failed: 3 failed");
    expect(report).toContain("needs a human: J02 needs a human after 2 attempts");
    expect(report).toContain("crash: J03: Tirion timed out after 5400s");
    expect(report).toContain(
      "J02 (Update form-data to the latest version) failed: J02 was rejected at verification",
    );
    expect(report).toContain("the gate still reports on J05: Coverage 55.0 LT 80.0");
  });

  it("charts an unclosed night as still on shift, with the missing finish as a crash", async () => {
    const { runsDir } = await seedNight({ withFinish: false });
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("- Discharged: still on shift (the log ends without night.finished)");
    expect(report).toContain("the log ends without night.finished");
    expect(result.model.hoursOnShift).toBeNull();
  });

  it("falls back to the built Sonar dashboard link when the gate recorded no analysis URL", async () => {
    const { runsDir } = await seedNight({ secondRun: false });
    const raw = (await fs.readFile(path.join(runsDir, "2026-12-19T21-04-11Z.jsonl"), "utf8")).replace(
      /"analysisUrl":"[^"]*"/g,
      '"analysisUrl":null',
    );
    await fs.writeFile(path.join(runsDir, "2026-12-19T21-04-11Z.jsonl"), raw, "utf8");
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain(
      "gate [OK](https://sonarcloud.io/dashboard?id=Swastikkkkk_request&branch=lazarus%2Fjob-J01)",
    );
  });
});

describe("recorded lessons", () => {
  it("records one lesson per failing job, from the job's last failing event", async () => {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    const t = (offset: number): string => new Date(Date.parse(NIGHT_START) + offset * 1000).toISOString();
    await fs.writeFile(
      path.join(runsDir, "2026-12-19T21-04-11Z.jsonl"),
      [
        line(t(0), "night", "night.started", { detail: { runId: "night-2026-12-19" } }),
        line(t(1), "night", "job.rejected", { job: "J01", detail: { stage: "verification", reasons: ["tests failed: 3 failed"] } }),
        line(t(2), "night", "job.needs_human", { job: "J01", detail: { attempts: 2, reasons: ["r".repeat(250), "a", "b", "c", "d", "e", "f"] } }),
        line(t(3), "night", "job.rejected", { job: "J05", detail: { stage: "gate", reasons: ["coverage below 80%"], concern: "build" } }),
        line(t(4), "night", "job.rejected", { job: "J03", detail: { stage: "verification", reasons: ["npm run build exits 2"] } }),
      ].join("\n") + "\n",
      "utf8",
    );
    const stateDir = path.join(tmpDir, "lessons");
    const result = await writeMorningReport({
      env: { ...nurseEnv(), LAZARUS_STATE_DIR: stateDir },
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    expect(result.lessonsRecorded).toBe(3);
    const byJob = new Map((await readLessons(10, { stateDir })).map((lesson) => [lesson.jobId, lesson]));
    expect([...byJob.keys()].sort()).toEqual(["J01", "J03", "J05"]);
    expect(byJob.get("J01")).toEqual({
      jobId: "J01",
      kind: "unknown",
      stage: "surgeon",
      reasons: ["r".repeat(200), "a", "b", "c", "d"],
      nightId: "night-2026-12-19",
      timestamp: t(2),
    });
    expect(byJob.get("J05")).toEqual({
      jobId: "J05",
      kind: "build",
      stage: "gate",
      reasons: ["coverage below 80%"],
      nightId: "night-2026-12-19",
      timestamp: t(3),
    });
    expect(byJob.get("J03")).toEqual({
      jobId: "J03",
      kind: "unknown",
      stage: "verifier",
      reasons: ["npm run build exits 2"],
      nightId: "night-2026-12-19",
      timestamp: t(4),
    });
  });

  it("keeps the report when recording lessons fails, logging it once to stderr", async () => {
    const { runsDir } = await seedNight();
    const blocker = path.join(tmpDir, "lessons-blocker");
    await fs.writeFile(blocker, "not a directory", "utf8");
    const writes: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
    try {
      const result = await writeMorningReport({
        env: { ...nurseEnv(), LAZARUS_STATE_DIR: blocker },
        runsDir,
        reportsDir: path.join(tmpDir, "reports"),
      });
      expect(result.lessonsRecorded).toBe(0);
      expect(await fs.readFile(result.markdownPath, "utf8")).toContain("# Morning report");
    } finally {
      stderr.mockRestore();
    }
    expect(writes).toHaveLength(1);
    expect(String(writes[0])).toContain("could not record lessons");
  });
});

describe("the report command", () => {
  it("writes the morning report for the latest night and says where", async () => {
    const { runsDir } = await seedNight({ secondRun: true });
    const stdout: string[] = [];
    const exit = await runReportCli(
      {
        env: nurseEnv(),
        runsDir,
        reportsDir: path.join(tmpDir, "reports"),
        stdout: { write: (text: string) => stdout.push(text) },
        stderr: { write: (text: string) => stdout.push(text) },
      },
      [],
    );
    expect(exit).toBe(0);
    expect(stdout.join("")).toContain("2026-12-19T23-30-00Z");
    expect(stdout.join("")).toContain(path.join(tmpDir, "reports", "morning-2026-12-19.md"));
  });

  it("charts a named run when given one and fails with exit 1 without a night", async () => {
    const { runsDir } = await seedNight({ secondRun: true });
    const stdout: string[] = [];
    const named = await runReportCli(
      {
        env: nurseEnv(),
        runsDir,
        reportsDir: path.join(tmpDir, "reports"),
        stdout: { write: (text: string) => stdout.push(text) },
        stderr: { write: (text: string) => stdout.push(text) },
      },
      ["2026-12-19T21-04-11Z"],
    );
    expect(named).toBe(0);
    expect(stdout.join("")).toContain("2026-12-19T21-04-11Z");

    const errors: string[] = [];
    const failed = await runReportCli(
      {
        env: nurseEnv(),
        runsDir: path.join(tmpDir, "nothing"),
        reportsDir: path.join(tmpDir, "reports"),
        stdout: { write: (text: string) => stdout.push(text) },
        stderr: { write: (text: string) => errors.push(text) },
      },
      [],
    );
    expect(failed).toBe(1);
    expect(errors.join("")).toContain("no night log found");
  });

  it("shows gate conditions table for merged jobs in the treatment log", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    // Check for the conditions table in the treatment log section
    expect(report).toContain("| Metric | Status | Actual Value | Error Threshold |");
    expect(report).toContain("| Coverage on New Code | OK | 83.3 | 80.0 |");
    expect(report).toContain("| Bugs on New Code | OK | 0 | 0 |");
  });
});

describe("toRelativeLink", () => {
  it("converts absolute path under cwd to ../../ relative link", () => {
    const abs = path.join(process.cwd(), "runs", "x.jsonl");
    expect(toRelativeLink(abs)).toBe("../../runs/x.jsonl");
  });

  it("returns null for path outside cwd (temp dir)", () => {
    const abs = path.join(os.tmpdir(), "x.jsonl");
    expect(toRelativeLink(abs)).toBeNull();
  });

  it("adds ../../ prefix to relative path", () => {
    expect(toRelativeLink("runs/x.jsonl")).toBe("../../runs/x.jsonl");
  });

  it("returns https URL unchanged", () => {
    expect(toRelativeLink("https://example.com/file.jsonl")).toBe("https://example.com/file.jsonl");
  });

  it("returns null unchanged", () => {
    expect(toRelativeLink(null)).toBeNull();
  });
});

describe("report content rules", () => {
  it("contains no U+2014 em dash character", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).not.toContain("—");
  });

  it("Chart source line holds no absolute path", async () => {
    const { runsDir } = await seedNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    // Find the Chart source line
    const chartSourceLine = report
      .split("\n")
      .find((line) => line.startsWith("- Chart source:"));
    expect(chartSourceLine).toBeDefined();
    // Should not contain an absolute path (starting with / or drive letter)
    expect(chartSourceLine).not.toMatch(/^\s*-\s*Chart source:\s*\//);
    expect(chartSourceLine).not.toMatch(/^\s*-\s*Chart source:\s*[A-Za-z]:\\/);
    // Should contain just the filename (or a relative link with the filename)
    expect(chartSourceLine).toContain("2026-12-19T21-04-11Z.jsonl");
  });
});

describe("a night over several log files", () => {
  const RUN_ID = "night-6";

  /** Leg 1: opens, measures, merges J01 and J02 with titles, never closes. */
  function legOneJsonl(): string {
    return [
      line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: RUN_ID } }),
      line("2026-12-20T20:00:05.000Z", "triage", "triage.vitals", { job: "triage", detail: BEFORE_VITALS }),
      line("2026-12-20T20:01:00.000Z", "night", "job.started", { job: "J01", detail: { title: "Fix the 34 failing tests", branch: "lazarus/job-J01" } }),
      line("2026-12-20T20:02:00.000Z", "merge", "job.merged", { job: "J01", detail: { jobId: "J01", commitSha: "1111111111111111111111111111111111111111", status: "merged", passed: true, pushed: true } }),
      line("2026-12-20T20:03:00.000Z", "night", "job.started", { job: "J02", detail: { title: "Update tough-cookie", branch: "lazarus/job-J02" } }),
      line("2026-12-20T20:04:00.000Z", "merge", "job.merged", { job: "J02", detail: { jobId: "J02", commitSha: "2222222222222222222222222222222222222222", status: "merged", passed: true, pushed: true } }),
    ].join("\n") + "\n";
  }

  /** Leg 2: resumes, re-measures, closes the night. */
  function legTwoJsonl(): string {
    return [
      line("2026-12-21T01:30:00.000Z", "night", "night.started", { detail: { runId: RUN_ID } }),
      line("2026-12-21T01:30:01.000Z", "night", "night.resumed", { detail: { message: "resumed at job 3 of 6, 60 steps skipped", job: 3, totalJobs: 6, stepsSkipped: 60 } }),
      line("2026-12-21T01:30:05.000Z", "triage", "triage.vitals", { job: "triage", detail: AFTER_VITALS }),
      line("2026-12-21T02:00:00.000Z", "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS", jobsAttempted: 6, jobsMerged: 2, jobsNeedsHuman: 0, jobsSkipped: 0 } }),
    ].join("\n") + "\n";
  }

  async function seedLegNight(): Promise<string> {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    await fs.writeFile(path.join(runsDir, "2026-12-20T20-00-00Z.jsonl"), legOneJsonl(), "utf8");
    await fs.writeFile(path.join(runsDir, "2026-12-21T01-30-00Z.jsonl"), legTwoJsonl(), "utf8");
    return runsDir;
  }

  it("charts both legs as one night: hours span both, restarts counted once, merges titled, both files named", async () => {
    const runsDir = await seedLegNight();
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const model = result.model;
    // The night starts in the first file and ends with the last file's night.finished.
    expect(model.admittedAt).toBe("2026-12-20T20:00:00.000Z");
    expect(model.dischargedAt).toBe("2026-12-21T02:00:00.000Z");
    expect(model.hoursOnShift).toBe(6);
    // Restarts count the night.resumed events across the files.
    expect(model.restarts).toBe(1);
    // Merges come from every file, with their titles from the first file's job.started.
    expect(model.treatments.map((treatment) => [treatment.jobId, treatment.title])).toEqual([
      ["J01", "Fix the 34 failing tests"],
      ["J02", "Update tough-cookie"],
    ]);
    // Before vitals from the first file, after from the last file that re-measured.
    const coverage = model.vitalsRows.find((row) => row.label === "Line coverage");
    expect(coverage?.before).toBe("12%");
    expect(coverage?.after).toBe("91%");
    // The report is named after the night's start, leg 1's.
    expect(result.date).toBe("2026-12-20");
    // The proof section names every log file of the night, in time order.
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("- Chart source: 2026-12-20T20-00-00Z.jsonl, 2026-12-21T01-30-00Z.jsonl");
    const html = await fs.readFile(result.htmlPath, "utf8");
    expect(html).toContain("2026-12-20T20-00-00Z.jsonl");
    expect(html).toContain("2026-12-21T01-30-00Z.jsonl");
    // The older legs' resume stated no gap seconds: no time-down line, as before.
    expect(model.restartsDownSeconds).toBeNull();
    expect(report).not.toContain("Time down between restarts");
  });

  it("charts the night from either leg's stamp and keeps another runId's file out", async () => {
    const runsDir = await seedLegNight();
    await fs.writeFile(
      path.join(runsDir, "2026-12-20T19-00-00Z.jsonl"),
      [
        line("2026-12-20T19:00:00.000Z", "night", "night.started", { detail: { runId: "night-5" } }),
        line("2026-12-20T19:05:00.000Z", "night", "job.started", { job: "J99", detail: { title: "Another night's job" } }),
        line("2026-12-20T19:06:00.000Z", "merge", "job.merged", { job: "J99", detail: { commitSha: "3333333333333333333333333333333333333333" } }),
        line("2026-12-20T19:07:00.000Z", "night", "night.finished", { detail: { reason: "NIGHT_MAX_HOURS" } }),
      ].join("\n") + "\n",
      "utf8",
    );
    // Charting the second leg's stamp still charts the whole night.
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
      runStamp: "2026-12-21T01-30-00Z",
    });
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(result.model.admittedAt).toBe("2026-12-20T20:00:00.000Z");
    expect(result.model.hoursOnShift).toBe(6);
    expect(result.model.restarts).toBe(1);
    expect(result.model.treatments.map((treatment) => treatment.jobId)).toEqual(["J01", "J02"]);
    // The other night's file is not mixed in.
    expect(report).not.toContain("J99");
    expect(report).not.toContain("2026-12-20T19-00-00Z.jsonl");
    expect(report).toContain("- Chart source: 2026-12-20T20-00-00Z.jsonl, 2026-12-21T01-30-00Z.jsonl");
  });

  it("charts a single file exactly as today", async () => {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    await fs.writeFile(path.join(runsDir, "2026-12-20T20-00-00Z.jsonl"), legOneJsonl(), "utf8");
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const jsonlPath = path.join(runsDir, "2026-12-20T20-00-00Z.jsonl");
    const direct = buildMorningModel({
      events: parseNightEvents(legOneJsonl()),
      checkpointRecords: [],
      sessionIds: new Map(),
      env: nurseEnv(),
      jsonlPath,
      runStamp: "2026-12-20T20-00-00Z",
    });
    expect(result.model.hoursOnShift).toBe(direct.hoursOnShift);
    expect(result.model.restarts).toBe(direct.restarts);
    expect(result.model.treatments).toEqual(direct.treatments);
    expect(result.model.vitalsRows).toEqual(direct.vitalsRows);
    expect(result.model.timeline).toBe(direct.timeline);
    expect(result.model.logProofPaths).toEqual([jsonlPath]);
    // No sibling file: the single-file report names only its own log.
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("- Chart source: 2026-12-20T20-00-00Z.jsonl");
    expect(report).not.toContain("2026-12-21T01-30-00Z.jsonl");
  });

  it("closes a multi-file night at its last event when no file wrote night.finished", async () => {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    await fs.writeFile(
      path.join(runsDir, "2026-12-20T20-00-00Z.jsonl"),
      `${line("2026-12-20T20:00:00.000Z", "night", "night.started", { detail: { runId: RUN_ID } })}\n`,
      "utf8",
    );
    await fs.writeFile(
      path.join(runsDir, "2026-12-21T01-30-00Z.jsonl"),
      [
        line("2026-12-21T01:30:00.000Z", "night", "night.started", { detail: { runId: RUN_ID } }),
        line("2026-12-21T01:35:00.000Z", "night", "night.watch", { detail: { round: 2 } }),
      ].join("\n") + "\n",
      "utf8",
    );
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    expect(result.model.dischargedAt).toBe("2026-12-21T01:35:00.000Z");
    expect(result.model.hoursOnShift).toBe(5.6);
  });
});

describe("one log file with several restarts", () => {
  const RUN_ID = "night-2026-12-22";
  const STAMP = "2026-12-22T21-00-00Z";
  const t = (offsetSeconds: number): string =>
    new Date(Date.parse("2026-12-22T21:00:00.000Z") + offsetSeconds * 1000).toISOString();

  async function seedSingleFileNight(content: string): Promise<string> {
    const runsDir = path.join(tmpDir, "runs");
    await fs.mkdir(runsDir, { recursive: true });
    await fs.writeFile(path.join(runsDir, `${STAMP}.jsonl`), content, "utf8");
    return runsDir;
  }

  it("charts the restarts: hours from the first to the last event, the gap total shown", async () => {
    const runsDir = await seedSingleFileNight(
      [
        line(t(0), "night", "night.started", { detail: { patientPath: "workspace/target/request", targetBranch: "master", runId: RUN_ID } }),
        line(t(30), "night", "job.started", { job: "J01", detail: { title: "Replace tough-cookie 2.x", branch: "lazarus/job-J01" } }),
        line(t(930), "night", "night.resumed", { detail: { runId: RUN_ID, sinceLastEventSeconds: 900, message: "resumed at job 2 of 2, 1 steps skipped", job: 2, totalJobs: 2, stepsSkipped: 1 } }),
        line(t(960), "merge", "job.merged", { job: "J01", detail: { jobId: "J01", commitSha: "5f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f90", status: "merged", passed: true, pushed: true } }),
        line(t(1260), "night", "night.resumed", { detail: { runId: RUN_ID, sinceLastEventSeconds: 300, message: "resumed at job 2 of 2, 1 steps skipped", job: 2, totalJobs: 2, stepsSkipped: 1 } }),
        line(t(1500), "night", "night.finished", { detail: { reason: "plan_complete", jobsAttempted: 1, jobsMerged: 1, jobsNeedsHuman: 0, jobsSkipped: 0, runStamp: STAMP } }),
      ].join("\n") + "\n",
    );
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const model = result.model;
    expect(model.admittedAt).toBe(t(0));
    expect(model.dischargedAt).toBe(t(1500));
    expect(model.hoursOnShift).toBe(0.4);
    expect(model.restarts).toBe(2);
    expect(model.restartsDownSeconds).toBe(1200);
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("- Hours on shift: [0.4]()");
    expect(report).toContain("- Restarts survived: [2]() (count of night.resumed events)");
    expect(report).toContain("- Time down between restarts: [20m]()");
    const html = await fs.readFile(result.htmlPath, "utf8");
    expect(html).toContain("<dt>Time down between restarts</dt><dd>20m</dd>");
  });

  it("leaves a night without restarts exactly as it was", async () => {
    const runsDir = await seedSingleFileNight(
      [
        line(t(0), "night", "night.started", { detail: { patientPath: "workspace/target/request", targetBranch: "master", runId: RUN_ID } }),
        line(t(10), "night", "job.started", { job: "J01", detail: { title: "Replace tough-cookie 2.x", branch: "lazarus/job-J01" } }),
        line(t(600), "night", "night.finished", { detail: { reason: "plan_complete", jobsAttempted: 1, jobsMerged: 0, jobsNeedsHuman: 0, jobsSkipped: 0, runStamp: STAMP } }),
      ].join("\n") + "\n",
    );
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    expect(result.model.restarts).toBe(0);
    expect(result.model.restartsDownSeconds).toBeNull();
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).not.toContain("Time down between restarts");
    // The shift section reads exactly as it did before restart gaps existed.
    const shift = report.slice(report.indexOf("## Shift"), report.indexOf("## Vitals"));
    expect(shift).toBe(
      [
        "## Shift",
        `- Admitted: ${t(0)}`,
        `- Discharged: ${t(600)}`,
        "- Hours on shift: [0.2]()",
        "- Restarts survived: [0]() (count of night.resumed events)",
        "- Planner: trace none, path unknown",
        `- Chart source: ${STAMP}.jsonl`,
      ].join("\n") + "\n\n",
    );
  });

  it("charts a restart that stated no seconds without a time-down line", async () => {
    const runsDir = await seedSingleFileNight(
      [
        line(t(0), "night", "night.started", { detail: { patientPath: "workspace/target/request", targetBranch: "master", runId: RUN_ID } }),
        line(t(900), "night", "night.resumed", { detail: { runId: RUN_ID, message: "resumed at job 2 of 2, 0 steps skipped", job: 2, totalJobs: 2, stepsSkipped: 0 } }),
        line(t(1800), "night", "night.finished", { detail: { reason: "plan_complete", jobsAttempted: 1, jobsMerged: 0, jobsNeedsHuman: 0, jobsSkipped: 0, runStamp: STAMP } }),
      ].join("\n") + "\n",
    );
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    expect(result.model.restarts).toBe(1);
    expect(result.model.restartsDownSeconds).toBeNull();
    const report = await fs.readFile(result.markdownPath, "utf8");
    expect(report).toContain("- Restarts survived: [1]() (count of night.resumed events)");
    expect(report).not.toContain("Time down between restarts");
  });
});
