import { describe, expect, it, vi } from "vitest";
import { buildPlainSummary, summaryDiscordMessage } from "../../src/handover/summary.js";
import type { MorningModel, VitalsRow, TreatmentEntry, Complication, NoSafeFixEntry } from "../../src/nurse/chart.js";
import type { DiscordMessage } from "../../src/handover/discord.js";

function makeVitalsRow(overrides: Partial<VitalsRow> = {}): VitalsRow {
  return {
    label: "Tests passing",
    before: "40",
    after: "50",
    arrow: "up",
    proofUrl: null,
    ...overrides,
  };
}

function makeTreatment(overrides: Partial<TreatmentEntry> = {}): TreatmentEntry {
  return {
    jobId: "J01",
    title: "Fix login bug",
    commitMessage: "merge job J01: Fix login bug (gate passed)",
    commitSha: "abc123",
    commitLink: "https://github.com/org/repo/commit/abc123",
    sessionId: "sess-1",
    sessionLink: "https://github.com/org/repo/actions/runs/1",
    gateStatus: "passed",
    gateLink: "https://sonarcloud.io/dashboard?id=test",
    gateConditions: [],
    traceIds: ["trace-1"],
    ...overrides,
  };
}

function makeComplication(overrides: Partial<Complication> = {}): Complication {
  return {
    kind: "rejected fix",
    job: "J02",
    text: "J02 was rejected at verification: tests failed",
    ...overrides,
  };
}

function makeModel(overrides: Partial<MorningModel> = {}): MorningModel {
  return {
    patientName: "test-repo",
    admittedAt: "2025-01-15T02:00:00.000Z",
    dischargedAt: "2025-01-15T06:00:00.000Z",
    hoursOnShift: 4,
    restarts: 0,
    logProofPath: "runs/2025-01-15T02-00-00Z.jsonl",
    vitalsRows: [
      makeVitalsRow({ label: "Tests passing", before: "40", after: "50", arrow: "up" }),
      makeVitalsRow({ label: "Sonar bugs", before: "3", after: "1", arrow: "down" }),
      makeVitalsRow({ label: "Line coverage", before: "80%", after: "80%", arrow: "flat" }),
      makeVitalsRow({ label: "npm audit findings", before: "5", after: "2", arrow: "down" }),
      makeVitalsRow({ label: "Outdated dependencies", before: "10", after: "10", arrow: "flat" }),
      makeVitalsRow({ label: "Vulnerabilities", before: "2", after: "0", arrow: "down" }),
      makeVitalsRow({ label: "Security hotspots", before: "3", after: "1", arrow: "down" }),
      makeVitalsRow({ label: "Code smells", before: "20", after: "15", arrow: "down" }),
      makeVitalsRow({ label: "Build", before: "failing", after: "passing", arrow: "up" }),
    ],
    timeline: "",
    treatments: [makeTreatment(), makeTreatment({ jobId: "J02", title: "Update deps" })],
    complications: [
      makeComplication({ job: "J03", text: "J03 was rejected at surgeon: build failed" }),
      // A crash without a job: the default J02 must not leak onto it.
      makeComplication({ kind: "crash", job: undefined, text: "Tirion timed out after 300s" }),
    ],
    failures: ["J03 (Fix API) failed: J03 was rejected at surgeon: build failed.", "Tirion timed out after 300s."],
    doctor: ["J04 needs a human after 2 attempts: gate timeout", "the gate still reports on J05: Coverage 55.0 LT 80.0"],
    planner: { traceId: "trace-plan", path: "triage → surgeon → verifier" },
    runStamp: "2025-01-15T02-00-00Z",
    noSafeFix: [],
    knownNoSafeFix: [],
    ...overrides,
  };
}

describe("buildPlainSummary", () => {
  it("builds full text with all sections", () => {
    const model = makeModel();
    const { subject, text } = buildPlainSummary(model, {
      nurseHeadline: "Night shift complete",
      reportUrl: "https://example.com/report.html",
      repoUrl: "https://github.com/org/repo",
      runUrl: "https://github.com/org/repo/actions/runs/123",
    });

    expect(subject).toBe("Lazarus night report: 2 fixes merged on test-repo");
    expect(text).toContain("Night shift complete");
    expect(text).toContain("Lazarus is a night crew of AI agents");
    expect(text).toContain("test-repo");
    expect(text).toContain("for 4.0 hours");
    expect(text).toContain("What changed:");
    expect(text).toContain("tests passing: 40 to 50 (better)");
    expect(text).toContain("bugs found by SonarQube: 3 to 1 (better)");
    expect(text).toContain("known security warnings in its packages: 5 to 2 (better)");
    // Outdated dependencies didn't change (10 to 10), so it's not shown
    expect(text).not.toContain("packages behind their latest version: 10 to 10");
    expect(text).toContain("security issues found by SonarQube: 2 to 0 (better)");
    expect(text).toContain("security spots to review: 3 to 1 (better)");
    expect(text).toContain("code quality warnings: 20 to 15 (better)");
    expect(text).toContain("build: failing to passing (better)");
    expect(text).toContain("What went wrong:");
    // One line per job: the failure's title fills in, the job id is not repeated.
    expect(text).toContain("- J03 (Fix API): rejected at surgeon: build failed");
    expect(text).toContain("- Tirion timed out after 300s");
    expect(text).not.toContain("J03: J03");
    expect(text).toContain("Needs you:");
    expect(text).toContain("- J04 needs a human after 2 attempts: gate timeout");
    expect(text).toContain("- the gate still reports on J05: Coverage 55.0 LT 80.0");
    expect(text).toContain("Full report: https://example.com/report.html");
    expect(text).toContain("Run log: https://github.com/org/repo/actions/runs/123");
    expect(text).toContain("Repo: https://github.com/org/repo");
    expect(text.length).toBeLessThan(1800);
  });

  it("lists a refused job under No safe fix, never under What went wrong or Needs you", () => {
    const reason = "no safe fix: javascript:S4790 in lib/helpers.js is required by HTTP Digest authentication";
    const model = makeModel({
      complications: [],
      failures: ["Nothing failed."],
      doctor: [],
      jobNoSafeFix: [
        { jobId: "J09", title: "Fix 1 SonarQube vulnerability in lib/helpers.js", reason },
      ],
    });
    const { text } = buildPlainSummary(model);
    expect(text).toContain(`- J09 (Fix 1 SonarQube vulnerability in lib/helpers.js): ${reason}`);
    const wrongIndex = text.indexOf("What went wrong:");
    const needsYouIndex = text.indexOf("Needs you:");
    const noSafeFixIndex = text.indexOf("No safe fix:");
    expect(text.slice(wrongIndex, needsYouIndex)).not.toContain("J09");
    expect(text.slice(needsYouIndex, noSafeFixIndex)).not.toContain("J09");
    expect(text.slice(noSafeFixIndex)).toContain("J09");
    expect(text).toContain("Nothing went wrong.");
    expect(text).toContain("Nothing needs you.");
  });

  it("handles null hoursOnShift", () => {
    const model = makeModel({ hoursOnShift: null });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("Last night it worked on test-repo.");
    expect(text).not.toContain("for ");
  });

  it("shows 'No measurable change' when nothing changed", () => {
    const model = makeModel({
      vitalsRows: [
        makeVitalsRow({ label: "Tests passing", before: "40", after: "40", arrow: "flat" }),
        makeVitalsRow({ label: "Sonar bugs", before: null, after: null, arrow: "unknown" }),
      ],
      treatments: [],
      complications: [],
      failures: [],
      doctor: [],
    });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("No measurable change.");
  });

  it("shows 'No fixes were merged' when no treatments", () => {
    const model = makeModel({ treatments: [] });
    const { text, subject } = buildPlainSummary(model);
    expect(text).toContain("No fixes were merged.");
    expect(subject).toBe("Lazarus night report: 0 fixes merged on test-repo");
  });

  it("uses singular '1 fix' in subject", () => {
    const model = makeModel({ treatments: [makeTreatment()] });
    const { subject } = buildPlainSummary(model);
    expect(subject).toBe("Lazarus night report: 1 fix merged on test-repo");
  });

  it("caps fixes at 8 and shows 'and N more'", () => {
    const treatments = Array.from({ length: 10 }, (_, i) => makeTreatment({ jobId: `J${i}`, title: `Fix ${i}` }));
    const model = makeModel({ treatments });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("10 fixes were merged");
    // Count the "- Fix" lines
    const fixLines = text.split("\n").filter((line) => line.startsWith("- Fix"));
    expect(fixLines.length).toBe(8);
    expect(text).toContain("and 2 more");
  });

  it("caps complications+failures at 5 total lines", () => {
    const complications = Array.from({ length: 3 }, (_, i) =>
      makeComplication({ job: `J${i}`, text: `Complication ${i}` }),
    );
    const failures = Array.from({ length: 4 }, (_, i) => `Failure ${i}`);
    const model = makeModel({ complications, failures });
    const { text } = buildPlainSummary(model);
    const wrongSection = text.split("What went wrong:")[1]?.split("Needs you:")[0] ?? "";
    const lines = wrongSection.trim().split("\n").filter((l) => l.startsWith("-"));
    expect(lines.length).toBe(5);
    expect(text).toContain("and 2 more");
  });

  it("shows 'Nothing went wrong' when no complications or failures", () => {
    const model = makeModel({ complications: [], failures: [] });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("Nothing went wrong.");
  });

  it("shows 'Nothing needs you' when no doctor items", () => {
    const model = makeModel({ doctor: [] });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("Nothing needs you.");
  });

  it("only includes provided links", () => {
    const model = makeModel();
    const { text } = buildPlainSummary(model, { reportUrl: "https://report.example.com" });
    expect(text).toContain("Full report: https://report.example.com");
    expect(text).not.toContain("Run log:");
    expect(text).not.toContain("Repo:");
  });

  it("unknown vitals labels pass through unchanged", () => {
    const model = makeModel({
      vitalsRows: [makeVitalsRow({ label: "Custom metric", before: "1", after: "2", arrow: "up" })],
    });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("Custom metric: 1 to 2 (worse)");
  });

  it("nurseHeadline becomes first line", () => {
    const model = makeModel();
    const { text } = buildPlainSummary(model, { nurseHeadline: "Custom headline" });
    expect(text.startsWith("Custom headline")).toBe(true);
  });
});

describe("buildPlainSummary 'What went wrong'", () => {
  function wrongLines(text: string): string[] {
    const afterWrong = text.split("What went wrong:")[1];
    if (!afterWrong) return [];
    // The section ends at "Not started for lack of time:" or "Needs you:" whichever comes first
    const endIdx = Math.min(
      afterWrong.indexOf("Not started for lack of time:") >= 0 ? afterWrong.indexOf("Not started for lack of time:") : Infinity,
      afterWrong.indexOf("Needs you:") >= 0 ? afterWrong.indexOf("Needs you:") : Infinity
    );
    const section = endIdx === Infinity ? afterWrong : afterWrong.slice(0, endIdx);
    return section.trim().split("\n").filter((line) => line.startsWith("-"));
  }

  it("the real test-night example: one line per job, plain reasons, no repeated job id", () => {
    // The night that produced the complaint: J01 rejected at surgeon with a
    // crashed Tirion, the same crash listed twice more, and no night.finished.
    const model = makeModel({
      treatments: [],
      dischargedAt: null,
      hoursOnShift: null,
      complications: [
        {
          kind: "rejected fix",
          job: "J01",
          title: "Upgrade karma to the latest release and run the full test suite again",
          text: "J01 was rejected at surgeon: Tirion exited with code 1",
        },
        { kind: "crash", job: "J01", text: "J01: Tirion exited with code 1" },
        { kind: "crash", text: "the log ends without night.finished: the night never closed cleanly" },
      ],
      failures: [
        "J01 (Upgrade karma ...) failed: J01 was rejected at surgeon: Tirion exited with code 1; J01: Tirion exited with code 1.",
      ],
    });
    const { text } = buildPlainSummary(model, {
      nurseHeadline: "Night stopped early: 0 merged, 1 rejected, 0 need a human",
    });

    // Night-level problem keeps its own line; the job gets exactly one line.
    expect(wrongLines(text)).toEqual([
      "- the log ends without night.finished: the night never closed cleanly",
      "- J01 (Upgrade karma to the latest release and run the full test...): rejected at surgeon: Tirion stopped before finishing the change",
    ]);
    expect(wrongLines(text).filter((line) => line.includes("J01"))).toHaveLength(1);
    expect(text).not.toContain("J01: J01");
    expect(text).not.toContain("Tirion exited with code");
    expect(text).toContain("Tirion stopped before finishing the change");
    expect(text).toContain("Night stopped early: 0 merged, 1 rejected, 0 need a human");
  });

  it("keeps the final outcome as the one reason per job", () => {
    const model = makeModel({
      complications: [
        { kind: "rejected fix", job: "J02", text: "J02 was rejected at verification: tests failed" },
        { kind: "needs a human", job: "J02", text: "J02 needs a human after 2 attempts: tests failed" },
      ],
      failures: [],
    });
    const { text } = buildPlainSummary(model);
    expect(wrongLines(text)).toEqual(["- J02: needs a human after 2 attempts: tests failed"]);
  });

  it("shows a job-level time skip in its own section", () => {
    const model = makeModel({
      complications: [
        { kind: "skipped", job: "J07", title: "Bump eslint", text: "J07: not enough time left in the night" },
      ],
      failures: [],
    });
    const { text } = buildPlainSummary(model);
    // What went wrong should be empty (only skipped jobs)
    expect(wrongLines(text)).toEqual([]);
    // Skipped jobs should appear in their own section
    expect(text).toContain("Not started for lack of time:");
    expect(text).toContain("- Not started for lack of time: J07 (Bump eslint)");
  });

  it("keeps a night-level time skip in its own section", () => {
    const model = makeModel({
      complications: [{ kind: "skipped", text: "not enough time left in the night" }],
      failures: [],
    });
    const { text } = buildPlainSummary(model);
    // What went wrong should be empty (only skipped jobs)
    expect(wrongLines(text)).toEqual([]);
    // Night-level skipped should appear in its own section
    expect(text).toContain("Not started for lack of time:");
    expect(text).toContain("- Not started for lack of time: skipped: not enough time left in the night");
  });

  it("keeps 'no time left for a retry' as it is", () => {
    const model = makeModel({
      complications: [
        { kind: "rejected fix", job: "J04", text: "J04 was rejected at surgeon: no time left for a retry" },
      ],
      failures: [],
    });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("- J04: rejected at surgeon: no time left for a retry");
  });

  it("takes the title from whichever complication of the job carries one", () => {
    const model = makeModel({
      complications: [
        { kind: "crash", job: "J05", text: "J05: Tirion exited with code 1" },
        { kind: "rejected fix", job: "J05", title: "Harden the gate", text: "J05 was rejected at gate: quality gate failed" },
      ],
      failures: [],
    });
    const { text } = buildPlainSummary(model);
    expect(wrongLines(text)).toEqual(["- J05 (Harden the gate): rejected at gate: quality gate failed"]);
  });

  it("shows a job that only has a failure line, once", () => {
    const model = makeModel({
      complications: [],
      failures: ["J06 (Fix docs) failed: build failed"],
    });
    const { text } = buildPlainSummary(model);
    expect(wrongLines(text)).toEqual(["- J06 (Fix docs): build failed"]);
  });

  it("ignores the 'Nothing failed.' placeholder", () => {
    const model = makeModel({ complications: [], failures: ["Nothing failed."] });
    const { text } = buildPlainSummary(model);
    expect(text).toContain("Nothing went wrong.");
  });

  it("stays under 1800 characters and trims long job lists with 'and N more'", () => {
    const treatments = Array.from({ length: 30 }, (_, i) =>
      makeTreatment({
        jobId: `J${String(i).padStart(2, "0")}`,
        title: `Fix number ${i}: a rather long job title that takes up room in the morning message`,
      }),
    );
    const complications = Array.from({ length: 10 }, (_, i) =>
      makeComplication({
        job: `J${String(i).padStart(2, "0")}`,
        text: `J${String(i).padStart(2, "0")} was rejected at surgeon: Tirion exited with code 1`,
      }),
    );
    const doctor = Array.from({ length: 12 }, (_, i) =>
      `J${String(i).padStart(2, "0")} needs a human after 3 attempts: a quite long reason that repeats itself ${"why".repeat(12)}`,
    );
    const model = makeModel({ treatments, complications, failures: [], doctor });
    const { text } = buildPlainSummary(model);
    expect(text.length).toBeLessThan(1800);
    expect(text).toMatch(/and \d+ more/);
    // The longest lists are trimmed, not printed in full.
    expect(text).not.toContain("Fix number 29");
  });

  it("never exceeds the budget even with one enormous line", () => {
    const model = makeModel({
      treatments: [],
      complications: [{ kind: "crash", job: "J01", text: `J01: ${"x".repeat(2000)}` }],
      failures: [],
      doctor: [],
    });
    const { text } = buildPlainSummary(model);
    expect(text.length).toBeLessThanOrEqual(1800);
  });
  it("handles the task example: one merged job and one time skip", () => {
    const model = makeModel({
      treatments: [makeTreatment({ jobId: "J01", title: "Fix login bug" })],
      complications: [
        { kind: "skipped", job: "J02", title: "Upgrade eslint", text: "J02: not enough time left in the night" },
      ],
      failures: [],
      doctor: [],
    });
    const { text } = buildPlainSummary(model);
    expect(wrongLines(text)).toEqual([]);
    expect(text).toContain("Not started for lack of time:");
    expect(text).toContain("- Not started for lack of time: J02 (Upgrade eslint)");
  });
});

describe("summaryDiscordMessage", () => {
  it("returns DiscordMessage with content and empty embeds", () => {
    const summary = { subject: "Test", text: "Short summary text" };
    const msg = summaryDiscordMessage(summary);
    expect(msg).toEqual({ content: "Short summary text", embeds: [] });
  });

  it("cuts content to 1990 chars at a line break", () => {
    const longText = "Line 1\n" + "x".repeat(2000);
    const summary = { subject: "Test", text: longText };
    const msg = summaryDiscordMessage(summary);
    expect(msg.content.length).toBeLessThanOrEqual(1990);
    // Should cut at the line break before 1990
    expect(msg.content.endsWith("\n")).toBe(false); // cut at line break, no trailing newline
    expect(msg.content).toBe("Line 1");
  });

  it("cuts at 1990 if no line break before limit", () => {
    const longText = "x".repeat(2000);
    const summary = { subject: "Test", text: longText };
    const msg = summaryDiscordMessage(summary);
    expect(msg.content.length).toBe(1990);
  });

  it("keeps text under 1990 unchanged", () => {
    const summary = { subject: "Test", text: "Short enough" };
    const msg = summaryDiscordMessage(summary);
    expect(msg.content).toBe("Short enough");
  });
});
