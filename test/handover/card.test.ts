import { describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildChatCard } from "../../src/handover/card.js";
import type { MorningModel, TreatmentEntry, VitalsRow } from "../../src/nurse/chart.js";

vi.mock("../../src/nurse/morning.js", () => ({
  writeMorningReport: vi.fn(),
}));

vi.mock("@future-agi/ai-evaluation", () => ({
  /** The fake SDK client: the constructor fails on the marker key, every call fails. */
  Evaluator: class {
    constructor(options: { fiApiKey?: string }) {
      if (options.fiApiKey === "fi-marker-throw") {
        throw new Error("the SDK client cannot be built");
      }
    }
    async evaluate(): Promise<never> {
      throw new Error("the SDK call failed");
    }
  },
}));

vi.mock("../../src/handover/discord.js", () => ({
  postDiscordMessage: vi.fn(async () => ({ posted: false, reason: "no webhook in the test" })),
}));

import { writeMorningReport } from "../../src/nurse/morning.js";
import { postDiscordMessage } from "../../src/handover/discord.js";
import { runReportCli } from "../../src/cli-report.js";

function makeVitalsRow(overrides: Partial<VitalsRow> = {}): VitalsRow {
  return {
    label: "npm audit findings",
    before: "24",
    after: "21",
    arrow: "down",
    proofUrl: null,
    ...overrides,
  };
}

function makeTreatment(overrides: Partial<TreatmentEntry> = {}): TreatmentEntry {
  return {
    jobId: "J02",
    title: "Update uuid to the latest version",
    commitMessage: "merge job J02: Update uuid to the latest version (gate passed)",
    commitSha: "abc1234",
    commitLink: "https://github.com/org/repo/commit/abc1234",
    sessionId: "sess-1",
    sessionLink: "https://github.com/org/repo/actions/runs/1",
    gateStatus: "passed",
    gateLink: "https://sonarcloud.io/dashboard?id=patient",
    gateConditions: [],
    traceIds: [],
    ...overrides,
  };
}

/** The night 6 shape: two merges, three needs-a-human jobs, two no-safe-fix jobs. */
function night6Model(overrides: Partial<MorningModel> = {}): MorningModel {
  return {
    patientName: "request",
    admittedAt: "2026-12-20T20:00:00.000Z",
    dischargedAt: "2026-12-21T02:12:00.000Z",
    hoursOnShift: 6.2,
    restarts: 1,
    logProofPath: "runs/2026-12-20T20-00-00Z.jsonl",
    vitalsRows: [
      makeVitalsRow(),
      makeVitalsRow({ label: "Tests passing", before: "312", after: "315", arrow: "up" }),
    ],
    timeline: "",
    treatments: [makeTreatment(), makeTreatment({ jobId: "J06", title: "Bump the semver range" })],
    complications: [
      {
        kind: "needs a human",
        job: "J01",
        text: [
          "J01 needs a human after 2 attempts: git -C /home/runner/work/lazarus/lazarus fetch failed",
          "fatal: unable to access https://github.com/org/repo/",
          "retry later",
        ].join("\n"),
      },
      {
        kind: "needs a human",
        job: "J03",
        text: [
          "J03 needs a human after 3 attempts: merge conflict in /home/runner/work/lazarus/lazarus/src/index.ts",
          "resolve it by hand",
        ].join("\n"),
      },
      {
        kind: "needs a human",
        job: "J07",
        text: [
          "J07 needs a human after 2 attempts: tirion stopped at /home/runner/work/lazarus/lazarus/test/handover/card.test.ts",
          "with an unhandled error",
        ].join("\n"),
      },
    ],
    failures: [],
    doctor: [],
    planner: { traceId: null, path: null },
    runStamp: "2026-12-20T20-00-00Z",
    noSafeFix: [],
    skippedNoSafeFix: [],
    knownNoSafeFix: [],
    jobNoSafeFix: [
      { jobId: "J04", title: "Pin lodash to a patched version", reason: "no safe fix: no patched release yet" },
      { jobId: "J05", title: "Update axios past the advisory", reason: "no safe fix: the fix breaks the tests" },
    ],
    ...overrides,
  };
}

describe("buildChatCard", () => {
  it("shows the partial text on a merged bullet and cuts only a long title", () => {
    const longTitle = "Fix the very long failing test description that keeps going on and on past the budget";
    const model = night6Model({
      treatments: [
        makeTreatment({ jobId: "J02", title: "Update uuid to the latest version", partial: "fixed 8 of 10 target tests; 2 still fail" }),
        makeTreatment({ jobId: "J06", title: longTitle, partial: "fixed 8 of 10 target tests; 2 still fail" }),
      ],
    });
    const { text } = buildChatCard(model);
    expect(text).toContain("• J02 Update uuid to the latest version (fixed 8 of 10 target tests; 2 still fail)");
    expect(text).toContain(`• J06 ${longTitle.slice(0, 67).trimEnd()}... (fixed 8 of 10 target tests; 2 still fail)`);
  });

  it("builds the night 6 card with the exact first four lines", () => {
    const { subject, text } = buildChatCard(night6Model());
    expect(subject).toBe("Lazarus night report: 2 fixes merged on request");
    const lines = text.split("\n");
    expect(lines.slice(0, 4)).toEqual([
      "🫀 Lazarus night on request",
      "⏱ 6.2 h on shift · 🔁 1 handover",
      "✅ 2 merged · 🛑 2 no safe fix · 🙋 3 need you",
      "🩺 Warnings 24 → 21",
    ]);
    expect(lines.slice(4)).toEqual([
      "",
      "✅ Merged",
      "• J02 Update uuid to the latest version",
      "• J06 Bump the semver range",
      "🙋 Needs you",
      "• J01 git -C lazarus/lazarus fetch failed",
      "• J03 merge conflict in src/index.ts",
      "• J07 tirion stopped at handover/card.test.ts",
      "🛑 No safe fix",
      "• J04 Pin lodash to a patched version",
      "• J05 Update axios past the advisory",
    ]);
    expect(text).not.toContain("/home/runner");
    expect(text).not.toContain("+1 more");
    expect(text.length).toBeLessThan(1900);
  });

  it("keeps each job in exactly one list, merged jobs first", () => {
    const model = night6Model({
      treatments: [
        makeTreatment({ jobId: "J01", title: "Recovered after a retry" }),
        makeTreatment(),
        makeTreatment({ jobId: "J06", title: "Bump the semver range" }),
      ],
    });
    const { text } = buildChatCard(model);
    const mergedSection = text.split("✅ Merged")[1]!.split("🙋 Needs you")[0]!;
    const needsSection = text.split("🙋 Needs you")[1]!.split("🛑 No safe fix")[0]!;
    const noSafeSection = text.split("🛑 No safe fix")[1] ?? "";
    for (const job of ["J01", "J02", "J03", "J04", "J05", "J06", "J07"]) {
      const sections = [mergedSection, needsSection, noSafeSection].filter((section) => section.includes(job));
      expect(sections, `job ${job} appears in ${sections.length} lists`).toHaveLength(1);
    }
    expect(mergedSection).toContain("• J01 Recovered after a retry");
    expect(needsSection).not.toContain("J01");
  });

  it("shows four items and '+2 more' for six merges", () => {
    const treatments = Array.from({ length: 6 }, (_, i) => makeTreatment({ jobId: `J${10 + i}`, title: `Fix ${i}` }));
    const { text } = buildChatCard(night6Model({ treatments }));
    const mergedSection = text.split("✅ Merged")[1]!.split("🙋 Needs you")[0]!;
    const bullets = mergedSection.split("\n").filter((line) => line.startsWith("•"));
    expect(bullets).toHaveLength(4);
    expect(text).toContain("+2 more");
    expect(text).not.toContain("+1 more");
  });

  it("shows all five items for five merges, never '+1 more'", () => {
    const treatments = Array.from({ length: 5 }, (_, i) => makeTreatment({ jobId: `J${10 + i}`, title: `Fix ${i}` }));
    const { text } = buildChatCard(night6Model({ treatments }));
    const mergedSection = text.split("✅ Merged")[1]!.split("🙋 Needs you")[0]!;
    const bullets = mergedSection.split("\n").filter((line) => line.startsWith("•"));
    expect(bullets).toHaveLength(5);
    expect(text.split("\n").some((line) => line.startsWith("+"))).toBe(false);
  });

  it("leaves out the Merged list and the warnings line when nothing merged and no vitals", () => {
    const { text } = buildChatCard(night6Model({ treatments: [], vitalsRows: [] }));
    expect(text).not.toContain("✅ Merged");
    expect(text).not.toContain("🩺 Warnings");
    expect(text).toContain("✅ 0 merged · 🛑 2 no safe fix · 🙋 3 need you");
  });

  it("writes unknown hours and plural handovers", () => {
    const { text } = buildChatCard(night6Model({ hoursOnShift: null, restarts: 2 }));
    expect(text.split("\n")[1]).toBe("⏱ unknown h on shift · 🔁 2 handovers");
  });

  it("cuts a long title at 70 characters and a long reason at 90", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [makeTreatment({ title: "T".repeat(100) })],
        complications: [{ kind: "needs a human", job: "J09", text: `J09 needs a human after 2 attempts: ${"r".repeat(200)}` }],
        jobNoSafeFix: [],
      }),
    );
    const titleLine = text.split("\n").find((line) => line.startsWith("• J02"))!;
    expect(titleLine).toBe(`• J02 ${"T".repeat(67)}...`);
    const reasonLine = text.split("\n").find((line) => line.startsWith("• J09"))!;
    expect(reasonLine).toBe(`• J09 ${"r".repeat(87)}...`);
  });

  it("keeps the job's last needs-a-human complication only", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [],
        jobNoSafeFix: [],
        complications: [
          { kind: "needs a human", job: "J01", text: "J01 needs a human after 1 attempts: first reason" },
          { kind: "rejected fix", job: "J01", text: "J01 was rejected at verification" },
          { kind: "needs a human", job: "J01", text: "J01 needs a human after 2 attempts: last reason" },
        ],
      }),
    );
    expect(text).toContain("• J01 last reason");
    expect(text).not.toContain("first reason");
  });

  it("appends the report and run links after an empty line when given", () => {
    const { text } = buildChatCard(night6Model(), {
      reportUrl: "https://example.com/report",
      runUrl: "https://example.com/run",
    });
    const lines = text.split("\n");
    expect(lines[lines.length - 3]).toBe("");
    expect(lines[lines.length - 2]).toBe("📄 Report: https://example.com/report");
    expect(lines[lines.length - 1]).toBe("🔗 Run: https://example.com/run");
  });

  it("uses the singular fix in the subject for one merge", () => {
    const { subject } = buildChatCard(night6Model({ treatments: [makeTreatment()] }));
    expect(subject).toBe("Lazarus night report: 1 fix merged on request");
  });

  it("drops list items from the end when the card runs over 1900 characters", () => {
    const { text } = buildChatCard(night6Model({ patientName: "r".repeat(1800) }));
    expect(text.length).toBeLessThan(1900);
    expect(text).not.toContain("🙋 Needs you");
  });
});

/** Seeds the mocked morning report: its model plus the .md and .html files the CLI updates. */
async function seedMockedMorning(reportsDir: string, model: MorningModel): Promise<void> {
  vi.mocked(writeMorningReport).mockResolvedValue({
    runStamp: "2026-12-20T20-00-00Z",
    date: "2026-12-20",
    markdownPath: path.join(reportsDir, "morning-2026-12-20.md"),
    htmlPath: path.join(reportsDir, "morning-2026-12-20.html"),
    model,
    lessonsRecorded: 0,
    nurse: { note: { headline: "A quiet night.", notes: [], nextNight: [] }, path: "fallback", reason: "test" },
  });
  await fs.writeFile(path.join(reportsDir, "morning-2026-12-20.md"), "# Morning report: request\n", "utf8");
  await fs.writeFile(
    path.join(reportsDir, "morning-2026-12-20.html"),
    "<!doctype html><html><body><main><p>chart</p></main></body></html>",
    "utf8",
  );
}

describe("the report command writes the card", () => {
  it("writes the card text to the .txt file, the Future AGI line last", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-card-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      const model = night6Model();
      await seedMockedMorning(reportsDir, model);
      const stdout: string[] = [];
      const exit = await runReportCli(
        {
          env: {
            LAZARUS_REPORT_URL: "https://example.com/report",
            LAZARUS_WORKFLOW_RUN_URL: "https://example.com/run",
          },
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: (text: string) => stdout.push(text) },
          stderr: { write: (text: string) => stdout.push(text) },
        },
        [],
      );
      expect(exit).toBe(0);
      const card = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.txt"), "utf8");
      const cardText = buildChatCard(model, { reportUrl: "https://example.com/report", runUrl: "https://example.com/run" }).text;
      expect(card.startsWith(cardText)).toBe(true);
      expect(card.split("\n").at(-1)).toBe("Future AGI: 5 of 5 offline checks passed, cloud scores off (no Future AGI keys)");
      expect(card).toContain("🫀 Lazarus night on request");
      expect(card).toContain("📄 Report: https://example.com/report");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("the report command and Future AGI", () => {
  it("writes the .eval.json with the local results and the summary line without FI keys", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-eval-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      const stderr: string[] = [];
      const exit = await runReportCli(
        {
          env: {},
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: () => {} },
          stderr: { write: (text: string) => stderr.push(text) },
        },
        [],
      );
      expect(exit).toBe(0);
      expect(stderr.join("")).toBe("");

      const results = JSON.parse(await fs.readFile(path.join(reportsDir, "morning-2026-12-20.eval.json"), "utf8"));
      expect(results.local).toHaveLength(5);
      expect(results.local.every((check: { passed: boolean }) => check.passed)).toBe(true);
      expect(results.cloud).toEqual([]);
      expect(results.summary.text).toBe("Future AGI: 5 of 5 offline checks passed, cloud scores off (no Future AGI keys)");
      const serialized = JSON.stringify(results);
      expect(serialized).not.toContain("fiApiKey");
      expect(serialized).not.toContain("fiSecretKey");

      const card = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.txt"), "utf8");
      expect(card.split("\n").at(-1)).toBe("Future AGI: 5 of 5 offline checks passed, cloud scores off (no Future AGI keys)");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("adds the section to the HTML and markdown reports and the line to the Discord message", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-eval-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      vi.mocked(postDiscordMessage).mockClear();
      const exit = await runReportCli(
        {
          env: {},
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: () => {} },
          stderr: { write: () => {} },
        },
        [],
      );
      expect(exit).toBe(0);

      const html = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.html"), "utf8");
      expect(html).toContain('<section id="futureagi">');
      expect(html).toContain("Checked by Future AGI");
      expect(html.indexOf('<section id="futureagi">')).toBeLessThan(html.indexOf("</main>"));

      const markdown = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.md"), "utf8");
      expect(markdown).toContain("## Checked by Future AGI");
      expect(markdown).toContain("| handover | length_less_than | 1.00 | passed |");

      const message = vi.mocked(postDiscordMessage).mock.calls[0]?.[0].message;
      expect(message?.content.endsWith("Future AGI: 5 of 5 offline checks passed, cloud scores off (no Future AGI keys)")).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("keeps the report and exits 0 when the Future AGI client cannot be built", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-eval-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      const stderr: string[] = [];
      const exit = await runReportCli(
        {
          env: { FI_API_KEY: "fi-marker-throw", FI_SECRET_KEY: "fi-marker-secret" },
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: () => {} },
          stderr: { write: (text: string) => stderr.push(text) },
        },
        [],
      );
      expect(exit).toBe(0);
      expect(stderr.join("")).toContain("Future AGI: not scored");
      const card = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.txt"), "utf8");
      expect(card.startsWith("🫀 Lazarus night on request")).toBe(true);
      expect(card).not.toContain("Future AGI:");
      await expect(fs.readFile(path.join(reportsDir, "morning-2026-12-20.eval.json"), "utf8")).rejects.toThrow();
      const html = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.html"), "utf8");
      expect(html).not.toContain("futureagi");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("carries not scored cloud results when the SDK call throws, and exits 0", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-eval-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      const stderr: string[] = [];
      const exit = await runReportCli(
        {
          env: { FI_API_KEY: "fi-test-key", FI_SECRET_KEY: "fi-test-secret" },
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: () => {} },
          stderr: { write: (text: string) => stderr.push(text) },
        },
        [],
      );
      expect(exit).toBe(0);
      expect(stderr.join("")).toBe("");

      const results = JSON.parse(await fs.readFile(path.join(reportsDir, "morning-2026-12-20.eval.json"), "utf8"));
      expect(results.cloud).toEqual([
        { name: "handover", metric: "Groundedness", score: null, reason: "not scored" },
        { name: "handover", metric: "Factual Accuracy", score: null, reason: "not scored" },
      ]);
      expect(results.summary.text).toBe(
        "Future AGI: handover grounded not scored, facts not scored, 5 of 5 offline checks passed, cloud not scored",
      );
      expect(JSON.stringify(results)).not.toContain("fi-test-key");
      const card = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.txt"), "utf8");
      expect(card.split("\n").at(-1)).toBe(
        "Future AGI: handover grounded not scored, facts not scored, 5 of 5 offline checks passed, cloud not scored",
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
