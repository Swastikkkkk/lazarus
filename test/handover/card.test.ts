import { describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCardButtons, buildChatCard, plainTitle, slackCard } from "../../src/handover/card.js";
import { toDiscord, toPlain, toSlack } from "../../src/handover/links.js";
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

vi.mock("../../src/handover/discord.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/handover/discord.js")>();
  return {
    ...actual,
    postDiscordMessage: vi.fn(async () => ({ posted: false, reason: "no webhook in the test" })),
  };
});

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
  it("builds the whole card for a good night, exactly in order", () => {
    const { subject, text } = buildChatCard(night6Model());
    expect(subject).toBe("Lazarus night report: 2 fixes merged on request");
    expect(text).toBe(
      [
        "☀️ **2 fixes merged on request**",
        "⏱ 6.2 h on shift · 🔌 stopped once, carried on",
        "🛡 Security warnings 24 → 21",
        "",
        "✅ [uuid updated](https://github.com/org/repo/commit/abc1234)",
        "✅ [Bump the semver range](https://github.com/org/repo/commit/abc1234)",
        "🙋 J01",
        "🙋 J03",
        "🙋 J07",
        "🛑 Pin lodash to a patched version · no safe fix",
        "🛑 Update axios past the advisory · no safe fix",
      ].join("\n"),
    );
    expect(text).not.toContain("/home/runner");
    expect(text).not.toContain("more");
    expect(text.length).toBeLessThan(1900);
  });

  it("uses the sun line with the singular fix for one merge", () => {
    const { subject, text } = buildChatCard(night6Model({ treatments: [makeTreatment()] }));
    expect(subject).toBe("Lazarus night report: 1 fix merged on request");
    expect(text.split("\n")[0]).toBe("☀️ **1 fix merged on request**");
  });

  it("swaps in the rain line when nothing merged", () => {
    const { subject, text } = buildChatCard(night6Model({ treatments: [] }));
    expect(subject).toBe("Lazarus night report: 0 fixes merged on request");
    const lines = text.split("\n");
    expect(lines[0]).toBe("🌧 **No fix merged on request tonight**");
    expect(text).not.toContain("☀️");
    // The trouble lines stay; the card is not empty.
    expect(lines).toContain("🙋 J01");
    expect(lines).toContain("🛑 Pin lodash to a patched version · no safe fix");
  });

  it("leaves out the shift and security lines when they have nothing to say", () => {
    const { text } = buildChatCard(
      night6Model({ hoursOnShift: null, restarts: 0, vitalsRows: [] }),
    );
    const lines = text.split("\n");
    expect(lines[0]).toBe("☀️ **2 fixes merged on request**");
    expect(lines[1]).toBe("");
    expect(text).not.toContain("⏱");
    expect(text).not.toContain("🔌");
    expect(text).not.toContain("🛡");
  });

  it("writes the stop part only when the night restarted, once and many times", () => {
    expect(buildChatCard(night6Model({ restarts: 0 })).text.split("\n")[1]).toBe("⏱ 6.2 h on shift");
    expect(buildChatCard(night6Model({ restarts: 1 })).text.split("\n")[1]).toBe(
      "⏱ 6.2 h on shift · 🔌 stopped once, carried on",
    );
    expect(buildChatCard(night6Model({ restarts: 3 })).text.split("\n")[1]).toBe(
      "⏱ 6.2 h on shift · 🔌 stopped 3 times, carried on",
    );
  });

  it("leaves out the time part when the hours are unknown, the stop part stays", () => {
    expect(buildChatCard(night6Model({ hoursOnShift: null })).text.split("\n")[1]).toBe(
      "🔌 stopped once, carried on",
    );
  });

  it("shows the security line only when both numbers are known and differ", () => {
    expect(buildChatCard(night6Model()).text).toContain("🛡 Security warnings 24 → 21");
    // Equal: nothing to say.
    expect(buildChatCard(night6Model({ vitalsRows: [makeVitalsRow({ before: "24", after: "24" })] })).text).not.toContain("🛡");
    // Unknown before or after: nothing to say.
    expect(buildChatCard(night6Model({ vitalsRows: [makeVitalsRow({ before: null })] })).text).not.toContain("🛡");
    expect(buildChatCard(night6Model({ vitalsRows: [makeVitalsRow({ after: null })] })).text).not.toContain("🛡");
    // No audit row at all: nothing to say.
    expect(buildChatCard(night6Model({ vitalsRows: [makeVitalsRow({ label: "Tests passing" })] })).text).not.toContain("🛡");
  });

  it("notes a partial merge with its numbers, or 'partly fixed' when they are missing", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [
          makeTreatment({ partial: "fixed 16 of 20 target tests; 4 still fail" }),
          makeTreatment({ jobId: "J06", title: "Bump the semver range", partial: "fixed some tests" }),
        ],
      }),
    );
    expect(text).toContain("✅ [uuid updated](https://github.com/org/repo/commit/abc1234) · 16 of 20");
    expect(text).toContain("✅ [Bump the semver range](https://github.com/org/repo/commit/abc1234) · partly fixed");
  });

  it("cuts a long title at 60 characters and keeps a short one whole", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [
          makeTreatment({ title: "T".repeat(100) }),
          makeTreatment({ jobId: "J06", title: "E".repeat(60) }),
        ],
      }),
    );
    expect(text).toContain(`✅ [${"T".repeat(57)}...](https://github.com/org/repo/commit/abc1234)`);
    expect(text).toContain(`✅ [${"E".repeat(60)}](https://github.com/org/repo/commit/abc1234)`);
  });

  it("falls back to the job id when a merged job has no title", () => {
    const { text } = buildChatCard(night6Model({ treatments: [makeTreatment({ title: "" })] }));
    expect(text).toContain("✅ [J02](https://github.com/org/repo/commit/abc1234)");
  });

  it("links the title only when the commit link is an http URL", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [
          makeTreatment({ commitLink: null }),
          makeTreatment({ jobId: "J06", title: "Bump the semver range", commitLink: "ftp://github.com/org/repo/commit/abc" }),
        ],
      }),
    );
    expect(text).toContain("✅ uuid updated\n");
    expect(text).toContain("✅ Bump the semver range\n");
    expect(text).not.toContain("ftp://");
  });

  it("keeps each job once, merged jobs first, and no job in two lists", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [makeTreatment({ jobId: "J01", title: "Recovered after a retry" }), makeTreatment()],
      }),
    );
    expect(text).toContain("✅ [Recovered after a retry](https://github.com/org/repo/commit/abc1234)");
    expect(text).not.toContain("🙋 J01");
    // J01 was merged, so only the other two needs-a-human jobs remain.
    expect(text.split("\n").filter((line) => line.startsWith("🙋"))).toEqual(["🙋 J03", "🙋 J07"]);
  });

  it("claims a no-safe-fix job only when no merged or needs-a-human job took it", () => {
    const { text } = buildChatCard(
      night6Model({
        jobNoSafeFix: [
          { jobId: "J02", title: "Already merged", reason: "no safe fix: stale" },
          { jobId: "J03", title: "Already needs a human", reason: "no safe fix: stale" },
          { jobId: "J08", title: "Truly refused", reason: "no safe fix: real" },
        ],
      }),
    );
    expect(text).toContain("🛑 Truly refused");
    expect(text).not.toContain("Already merged");
    expect(text).not.toContain("Already needs a human");
  });

  it("keeps the job's last needs-a-human complication and its title only", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [],
        jobNoSafeFix: [],
        complications: [
          { kind: "needs a human", job: "J01", title: "First plan", text: "J01 needs a human after 1 attempts: first reason" },
          { kind: "rejected fix", job: "J01", title: "Rejected", text: "J01 was rejected at verification" },
          { kind: "needs a human", job: "J01", title: "Last plan", text: "J01 needs a human after 2 attempts: last reason" },
        ],
      }),
    );
    expect(text).toContain("🙋 Last plan");
    expect(text).not.toContain("First plan");
    expect(text).not.toContain("Rejected");
    expect(text).not.toContain("last reason");
  });

  it("shows a needs-a-human job's id when it has no title", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [],
        jobNoSafeFix: [],
        complications: [{ kind: "needs a human", job: "J09", text: "J09 needs a human after 2 attempts: gate timeout" }],
      }),
    );
    expect(text).toContain("🙋 J09");
  });

  it("shows at most 3, 3 and 3 job lines, each overlong list ending with its own 'and N more'", () => {
    const treatments = Array.from({ length: 6 }, (_, i) => makeTreatment({ jobId: `J${10 + i}`, title: `Fix ${i}` }));
    const merged = buildChatCard(night6Model({ treatments })).text.split("\n");
    expect(merged.filter((line) => line.startsWith("✅ ["))).toHaveLength(3);
    expect(merged).toContain("✅ and 3 more");

    const three = buildChatCard(
      night6Model({ treatments: Array.from({ length: 3 }, (_, i) => makeTreatment({ jobId: `J${10 + i}`, title: `Fix ${i}` })) }),
    ).text;
    expect(three).not.toContain("more");

    const needsYou = buildChatCard(
      night6Model({
        treatments: [],
        jobNoSafeFix: [],
        complications: ["J10", "J11", "J12", "J13"].map((job) => ({
          kind: "needs a human" as const,
          job,
          text: `${job} needs a human after 2 attempts: stuck`,
        })),
      }),
    ).text.split("\n");
    expect(needsYou.filter((line) => line.startsWith("🙋 J"))).toHaveLength(3);
    expect(needsYou).toContain("🙋 and 1 more");

    const noSafeFix = buildChatCard(
      night6Model({
        treatments: [],
        complications: [],
        jobNoSafeFix: ["J10", "J11", "J12", "J13"].map((jobId) => ({ jobId, title: `Refuse ${jobId}`, reason: "no safe fix" })),
      }),
    ).text.split("\n");
    expect(noSafeFix.filter((line) => line.startsWith("🛑 Refuse"))).toHaveLength(3);
    expect(noSafeFix).toContain("🛑 and 1 more");
  });

  it("keeps the report, run and ticket URLs out of the card text; the buttons carry them", () => {
    const model = night6Model();
    const { text } = buildChatCard(model);
    expect(text).not.toContain("example.com");
    const buttons = buildCardButtons(model, {
      reportUrl: "https://example.com/report",
      runUrl: "https://example.com/run",
    });
    expect(buttons.map((button) => button.url)).toEqual([
      "https://example.com/report",
      "https://example.com/run",
    ]);
  });

  it("leaves an overlong patient name to the payload cut instead of dropping lines", () => {
    const { text } = buildChatCard(night6Model({ patientName: "r".repeat(1800) }));
    expect(text).toContain(`☀️ **2 fixes merged on ${"r".repeat(1800)}**`);
    expect(text).toContain("🙋 J01");
    const payload = slackCard(text, []);
    const section = payload.blocks[0] as { type: "section"; text: { text: string } };
    expect(section.text.text.length).toBeLessThanOrEqual(2900);
  });
});

describe("plainTitle", () => {
  /** Every row of the card-title table: the title, its done and its not-done phrasing. */
  const rows: [string, string, string][] = [
    ["Fix the 10 failing tests in tests/test-https.js", "10 failing tests fixed in test-https.js", "10 failing tests in test-https.js"],
    ["Fix the 1 failing test in tests/test-a.js", "1 failing test fixed in test-a.js", "1 failing test in test-a.js"],
    ["Update uuid to the latest version", "uuid updated", "uuid is out of date"],
    ["Upgrade karma to 6.4.4 in package.json, which clears braces", "karma upgraded", "karma needs an upgrade"],
    ["Add tests for 12 untested lines in request.js (lines 269 to 604)", "tests added for request.js", "request.js needs tests"],
    ["Add a test for 1 untested line in lib/auth.js (line 23)", "tests added for auth.js", "auth.js needs tests"],
    ["Fix 1 SonarQube vulnerability in lib/helpers.js", "weak spot closed in helpers.js", "weak spot in helpers.js"],
    ["Fix 2 SonarQube bugs in lib/oauth.js", "bug fixed in oauth.js", "bug in oauth.js"],
    ["Fix 3 SonarQube code smells in lib/auth.js", "auth.js tidied up", "auth.js is untidy"],
    ["Remove or replace the devDependency coveralls, which pulls in form-data", "coveralls removed", "coveralls is unsafe"],
  ];

  it.each(rows)("shortens the title both ways: %s", (title, done, undone) => {
    expect(plainTitle(title, true)).toBe(done);
    expect(plainTitle(title, false)).toBe(undone);
  });

  it("leaves any other title unchanged, both ways", () => {
    for (const title of [
      "Bump the semver range",
      "Fix the 10 failing tests",
      "Fix the 3 failing tests with no known file",
      "Upgrade uuid to clear its npm audit advisories",
      "Make npm test exit 0",
      "Fix issue #3: the login redirect",
      "Clear the 5 SonarQube code smells",
      "",
    ]) {
      expect(plainTitle(title, true)).toBe(title);
      expect(plainTitle(title, false)).toBe(title);
    }
  });
});

describe("buildChatCard job links", () => {
  it("links every job line to the night's page with a site and a run stamp", () => {
    const { text } = buildChatCard(night6Model(), { siteUrl: "https://site.example" });
    expect(text).toContain("✅ [uuid updated](https://site.example/nights/2026-12-20T20-00-00Z/J02)");
    expect(text).toContain("✅ [Bump the semver range](https://site.example/nights/2026-12-20T20-00-00Z/J06)");
    expect(text).toContain("🙋 [J01](https://site.example/nights/2026-12-20T20-00-00Z/J01)");
    expect(text).toContain("🛑 [Pin lodash to a patched version](https://site.example/nights/2026-12-20T20-00-00Z/J04) · no safe fix");
    expect(text).not.toContain("github.com/org/repo/commit");
  });

  it("drops a trailing slash from the site URL before building the page links", () => {
    const { text } = buildChatCard(night6Model(), { siteUrl: "https://site.example///" });
    expect(text).toContain("https://site.example/nights/2026-12-20T20-00-00Z/J02");
  });

  it("links the merged list's 'and N more' line to the night's fixes when the site is known", () => {
    const treatments = Array.from({ length: 4 }, (_, i) => makeTreatment({ jobId: `J${10 + i}`, title: `Fix ${i}` }));
    const { text } = buildChatCard(night6Model({ treatments }), { siteUrl: "https://site.example" });
    expect(text).toContain("[✅ and 1 more](https://site.example/nights/2026-12-20T20-00-00Z#fixes)");
  });

  it("keeps the commit links and leaves the other lines plain without a site", () => {
    const { text } = buildChatCard(night6Model());
    expect(text).toContain("✅ [uuid updated](https://github.com/org/repo/commit/abc1234)");
    expect(text).toContain("🙋 J01");
    expect(text).toContain("🛑 Pin lodash to a patched version · no safe fix");
    expect(text).not.toContain("/nights/");
  });

  it("falls back to the commit links when the run stamp is unknown, even with a site", () => {
    const { text } = buildChatCard(night6Model({ runStamp: null }), { siteUrl: "https://site.example" });
    expect(text).toContain("✅ [uuid updated](https://github.com/org/repo/commit/abc1234)");
    expect(text).toContain("🙋 J01");
    expect(text).not.toContain("/nights/");
  });
});

describe("buildChatCard job order", () => {
  it("puts failing-tests and upgrade jobs before added-tests jobs", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [
          makeTreatment({ jobId: "J03", title: "Add tests for 4 untested lines in src/a.js (lines 10 to 40)" }),
          makeTreatment({ jobId: "J05", title: "Fix the 3 failing tests in tests/b.test.js" }),
          makeTreatment({ jobId: "J02", title: "Upgrade karma to 6.4.4 in package.json, which clears braces" }),
        ],
      }),
    );
    expect(text.split("\n").filter((line) => line.startsWith("✅"))).toEqual([
      "✅ [3 failing tests fixed in b.test.js](https://github.com/org/repo/commit/abc1234)",
      "✅ [karma upgraded](https://github.com/org/repo/commit/abc1234)",
      "✅ [tests added for a.js](https://github.com/org/repo/commit/abc1234)",
    ]);
  });

  it("keeps the order of every other job, added tests among them", () => {
    const { text } = buildChatCard(
      night6Model({
        treatments: [
          makeTreatment({ jobId: "J01", title: "Bump the semver range" }),
          makeTreatment({ jobId: "J03", title: "Add tests for 4 untested lines in src/a.js (lines 10 to 40)" }),
          makeTreatment({ jobId: "J07", title: "Pin lodash to a patched version" }),
        ],
      }),
    );
    expect(text.split("\n").filter((line) => line.startsWith("✅"))).toEqual([
      "✅ [Bump the semver range](https://github.com/org/repo/commit/abc1234)",
      "✅ [tests added for a.js](https://github.com/org/repo/commit/abc1234)",
      "✅ [Pin lodash to a patched version](https://github.com/org/repo/commit/abc1234)",
    ]);
  });
});

describe("buildChatCard cured failing-tests jobs", () => {
  /** A night whose three needs-a-human jobs are two failing-tests jobs and one update. */
  function curedModel(stillFailingFiles?: string[]): MorningModel {
    return night6Model({
      treatments: [],
      jobNoSafeFix: [],
      complications: [
        {
          kind: "needs a human",
          job: "J01",
          title: "Fix the 10 failing tests in tests/test-https.js",
          text: "J01 needs a human after 2 attempts: stuck",
        },
        {
          kind: "needs a human",
          job: "J02",
          title: "Fix the 1 failing test in tests/test-a.js",
          text: "J02 needs a human after 2 attempts: stuck",
        },
        {
          kind: "needs a human",
          job: "J03",
          title: "Update form-data to the latest version",
          text: "J03 needs a human after 2 attempts: stuck",
        },
      ],
      ...(stillFailingFiles === undefined ? {} : { stillFailingFiles }),
    });
  }

  it("leaves out a failing-tests job whose file the last measurement no longer lists", () => {
    const { text } = buildChatCard(curedModel(["tests/test-a.js"]));
    expect(text).not.toContain("test-https.js");
    expect(text).toContain("🙋 1 failing test in test-a.js");
    // A title that is not a failing-tests job is never left out.
    expect(text).toContain("🙋 form-data is out of date");
  });

  it("keeps a failing-tests job whose file the last measurement still lists", () => {
    const { text } = buildChatCard(curedModel(["tests/test-https.js"]));
    expect(text).toContain("🙋 10 failing tests in test-https.js");
    expect(text).not.toContain("🙋 1 failing test in test-a.js");
  });

  it("leaves out every failing-tests job when the last measurement lists none", () => {
    const { text } = buildChatCard(curedModel([]));
    expect(text).not.toContain("test-https.js");
    expect(text).not.toContain("test-a.js");
    expect(text).toContain("🙋 form-data is out of date");
  });

  it("leaves every job in when stillFailingFiles is unknown", () => {
    const { text } = buildChatCard(curedModel());
    expect(text).toContain("🙋 10 failing tests in test-https.js");
    expect(text).toContain("🙋 1 failing test in test-a.js");
    expect(text).toContain("🙋 form-data is out of date");
  });
});

describe("buildCardButtons", () => {
  const model = night6Model();

  it("returns the five buttons in order when every URL is known", () => {
    const buttons = buildCardButtons(model, {
      siteUrl: "https://site.example",
      reportUrl: "https://example.com/report",
      ticketsUrl: "https://example.com/tickets",
      runUrl: "https://example.com/run",
    });
    expect(buttons).toEqual([
      { label: "Watch your night", emoji: "▶️", url: "https://site.example/comeback/2026-12-20T20-00-00Z" },
      { label: "Report", emoji: "📄", url: "https://example.com/report" },
      { label: "Tickets", emoji: "🎫", url: "https://example.com/tickets" },
      { label: "See everything", emoji: "🔎", url: "https://site.example/proof" },
      { label: "Run", emoji: "🧾", url: "https://example.com/run" },
    ]);
  });

  it("drops the Watch button when nothing merged or the run stamp is unknown, keeping See everything", () => {
    const nothingMerged = buildCardButtons(night6Model({ treatments: [] }), { siteUrl: "https://site.example" });
    expect(nothingMerged).toEqual([{ label: "See everything", emoji: "🔎", url: "https://site.example/proof" }]);

    const noStamp = buildCardButtons(night6Model({ runStamp: null }), { siteUrl: "https://site.example" });
    expect(noStamp).toEqual([{ label: "See everything", emoji: "🔎", url: "https://site.example/proof" }]);
  });

  it("returns nothing when no URL is known", () => {
    expect(buildCardButtons(model)).toEqual([]);
    expect(buildCardButtons(model, {})).toEqual([]);
  });

  it("keeps only http and https URLs", () => {
    const buttons = buildCardButtons(model, {
      siteUrl: "not-a-url",
      reportUrl: "javascript:alert(1)",
      ticketsUrl: "ftp://example.com/tickets",
      runUrl: "http://example.com/run",
    });
    expect(buttons).toEqual([{ label: "Run", emoji: "🧾", url: "http://example.com/run" }]);
  });

  it("drops trailing slashes from the site URL", () => {
    const buttons = buildCardButtons(model, { siteUrl: "https://site.example///" });
    expect(buttons.map((button) => button.url)).toEqual([
      "https://site.example/comeback/2026-12-20T20-00-00Z",
      "https://site.example/proof",
    ]);
  });
});

describe("slackCard", () => {
  const text = "☀️ **2 fixes** · [Report](https://r.example/x)";
  const buttons = [
    { label: "Watch your night", emoji: "▶️", url: "https://site.example/comeback/stamp" },
    { label: "Report", emoji: "📄", url: "https://r.example/x" },
  ];

  it("builds the full payload with a primary first button", () => {
    const payload = slackCard(text, buttons);
    expect(payload).toEqual({
      text: toSlack(text),
      unfurl_links: false,
      unfurl_media: false,
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: toSlack(text) } },
        {
          type: "actions",
          elements: [
            {
              type: "button",
              text: { type: "plain_text", text: "▶️ Watch your night", emoji: true },
              url: "https://site.example/comeback/stamp",
              style: "primary",
            },
            {
              type: "button",
              text: { type: "plain_text", text: "📄 Report", emoji: true },
              url: "https://r.example/x",
            },
          ],
        },
      ],
    });
  });

  it("omits the actions block without buttons", () => {
    const payload = slackCard(text, []);
    expect(payload.blocks).toHaveLength(1);
    expect(payload.blocks[0]).toEqual({ type: "section", text: { type: "mrkdwn", text: toSlack(text) } });
  });

  it("cuts the section text at a line end to 2900 characters", () => {
    const long = `${"a".repeat(100)}\n`.repeat(35); // 3535 characters, a line end near 2827
    const payload = slackCard(long, []);
    const section = payload.blocks[0] as { type: "section"; text: { text: string } };
    expect(section.text.text.length).toBe(2827);
    expect(section.text.text.split("\n")).toHaveLength(28);
    expect(payload.text).toBe(toSlack(long)); // the top-level text is untouched
  });

  it("cuts at the budget when no line end is near", () => {
    const payload = slackCard("x".repeat(3000), []);
    const section = payload.blocks[0] as { type: "section"; text: { text: string } };
    expect(section.text.text).toBe("x".repeat(2900));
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
  it("writes the plain card and the button lines to the .txt file, the Future AGI line last", async () => {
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
      const plainCard = toPlain(buildChatCard(model).text);
      expect(card.startsWith(`${plainCard}\n\nReport: https://example.com/report\nRun: https://example.com/run\n`)).toBe(true);
      expect(card.split("\n").at(-1)).toBe("Future AGI: 5 of 5 offline checks passed, cloud scores off (no Future AGI keys)");
      expect(card).toContain("☀️ 2 fixes merged on request");
      expect(card).not.toContain("[Update uuid"); // the plain text has no link syntax
      expect(stdout.join("")).toContain(path.join(reportsDir, "morning-2026-12-20.slack"));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes the Slack payload to the .slack file and lists it on stdout", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-slack-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      const stdout: string[] = [];
      const exit = await runReportCli(
        {
          env: {
            LAZARUS_SITE_URL: "https://site.example/",
            LAZARUS_TICKETS_URL: "   ",
            LAZARUS_REPORT_URL: "https://example.com/report",
          },
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: (text: string) => stdout.push(text) },
          stderr: { write: (text: string) => stdout.push(text) },
        },
        [],
      );
      expect(exit).toBe(0);
      const slackPath = path.join(reportsDir, "morning-2026-12-20.slack");
      expect(stdout.join("")).toContain(slackPath);
      const payload = JSON.parse(await fs.readFile(slackPath, "utf8")) as ReturnType<typeof slackCard>;
      const { text } = buildChatCard(night6Model(), { siteUrl: "https://site.example" });
      expect(payload.text).toBe(toSlack(text));
      expect(payload.blocks[0]).toEqual({ type: "section", text: { type: "mrkdwn", text: toSlack(text) } });
      // The site URL lost its trailing slash; the blank tickets URL is not set.
      expect(JSON.stringify(payload)).toContain("https://site.example/comeback/2026-12-20T20-00-00Z");
      expect(JSON.stringify(payload)).not.toContain("Tickets");

      const txt = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.txt"), "utf8");
      expect(txt).toContain("Watch your night: https://site.example/comeback/2026-12-20T20-00-00Z");
      expect(txt).toContain("Report: https://example.com/report");
      expect(txt).toContain("See everything: https://site.example/proof");
      expect(txt).not.toContain("Tickets:");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("reports Discord posted when the webhook accepts the card message", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-posted-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      vi.mocked(postDiscordMessage).mockResolvedValueOnce({
        posted: true,
        mode: "webhook",
        reason: "ok",
        messageId: "msg-1",
      });
      const stdout: string[] = [];
      const exit = await runReportCli(
        {
          env: {},
          runsDir: path.join(tmpDir, "runs"),
          reportsDir,
          stdout: { write: (text: string) => stdout.push(text) },
          stderr: { write: () => {} },
        },
        [],
      );
      expect(exit).toBe(0);
      expect(stdout.join("")).toContain("Discord: posted");
      // The card message went out, not the old eval-line summary.
      const message = vi.mocked(postDiscordMessage).mock.calls.at(-1)?.[0].message;
      expect(message?.content.startsWith("☀️ **2 fixes merged on request**")).toBe(true);
      expect(message?.content).not.toContain("Future AGI");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("writes the card alone to the .txt file when no button URL is set", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-nobuttons-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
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
      const card = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.txt"), "utf8");
      const plainCard = toPlain(buildChatCard(night6Model()).text);
      expect(card.startsWith(plainCard)).toBe(true);
      expect(card).not.toContain("Report: ");
      expect(card).not.toContain("Run: ");
      expect(card.split("\n").at(-1)).toBe("Future AGI: 5 of 5 offline checks passed, cloud scores off (no Future AGI keys)");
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

  it("adds the section to the HTML and markdown reports, and sends the card with buttons to Discord without the eval line", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-eval-"));
    try {
      const reportsDir = path.join(tmpDir, "reports");
      await fs.mkdir(reportsDir, { recursive: true });
      await seedMockedMorning(reportsDir, night6Model());
      vi.mocked(postDiscordMessage).mockClear();
      const exit = await runReportCli(
        {
          env: { LAZARUS_REPORT_URL: "https://example.com/report" },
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
      expect(message?.content.startsWith("☀️ **2 fixes merged on request**")).toBe(true);
      expect(message?.content).not.toContain("Future AGI");
      expect(message?.embeds).toEqual([]);
      expect(message?.flags).toBe(4);
      expect(message?.components).toEqual([
        {
          type: 1,
          components: [
            { type: 2, style: 5, label: "Report", emoji: { name: "📄" }, url: "https://example.com/report" },
          ],
        },
      ]);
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
      expect(card.startsWith("☀️ 2 fixes merged on request")).toBe(true);
      expect(card).not.toContain("Future AGI:");
      await expect(fs.readFile(path.join(reportsDir, "morning-2026-12-20.eval.json"), "utf8")).rejects.toThrow();
      const html = await fs.readFile(path.join(reportsDir, "morning-2026-12-20.html"), "utf8");
      expect(html).not.toContain("futureagi");
      // The Slack payload is written even when nothing was scored.
      const slack = JSON.parse(await fs.readFile(path.join(reportsDir, "morning-2026-12-20.slack"), "utf8")) as {
        blocks: Array<{ type: string }>;
      };
      expect(slack.blocks.map((block) => block.type)).toEqual(["section"]);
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