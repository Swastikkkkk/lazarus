import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeMorningReport } from "../../src/nurse/morning.js";
import { buildMorningModel, type MorningModel } from "../../src/nurse/chart.js";
import { parseNightEvents } from "../../src/nurse/events.js";
import { renderMorningMarkdown } from "../../src/nurse/markdown.js";
import { renderChartHtml } from "../../src/nurse/html.js";
import { buildChatCard } from "../../src/handover/card.js";
import type { NoSafeFixEntry } from "../../src/memory/no-safe-fix.js";
import { nightJsonl, nurseEnv } from "./fixtures.js";

let tmpDir: string;
let oldOmegaHome: string | undefined;

const KNOWN_MD5: NoSafeFixEntry = {
  file: "lib/md5.js",
  rule: "javascript:S2137",
  lineHash: "a1".repeat(32),
  reason: "no safe fix: MD5 is required by HTTP Digest authentication",
  nightId: "night-2026-12-18",
};
const KNOWN_SHA1: NoSafeFixEntry = {
  file: "lib/sha1.js",
  rule: "javascript:S4426",
  lineHash: "b2".repeat(32),
  reason: "no safe fix: SHA-1 signs the OAuth body hash",
  nightId: "night-2026-12-19",
};

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "lazarus-nurse-nsf-"));
  oldOmegaHome = process.env.OMEGA_HOME;
  process.env.OMEGA_HOME = path.join(tmpDir, "omega");
});

afterEach(async () => {
  if (oldOmegaHome === undefined) delete process.env.OMEGA_HOME;
  else process.env.OMEGA_HOME = oldOmegaHome;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

/** Writes one night's log into a temp runs directory. */
async function seedNight(): Promise<string> {
  const runsDir = path.join(tmpDir, "runs");
  await fs.mkdir(runsDir, { recursive: true });
  await fs.writeFile(path.join(runsDir, "2026-12-19T21-04-11Z.jsonl"), nightJsonl(), "utf8");
  return runsDir;
}

async function seedMemory(runsDir: string, content: string): Promise<void> {
  const stateDir = path.join(runsDir, "state");
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(stateDir, "no-safe-fix.json"), content, "utf8");
}

function modelWith(knownNoSafeFix?: readonly NoSafeFixEntry[]): MorningModel {
  return buildMorningModel({
    events: parseNightEvents(nightJsonl()),
    checkpointRecords: [],
    sessionIds: new Map([["J01", "sess-1J01-retry"]]),
    env: nurseEnv(),
    jsonlPath: "runs/2026-12-19T21-04-11Z.jsonl",
    runStamp: "2026-12-19T21-04-11Z",
    ...(knownNoSafeFix === undefined ? {} : { knownNoSafeFix }),
  });
}

describe("the known no-safe-fix section", () => {
  it("lists file, rule, reason and the finding night in the markdown and html reports", async () => {
    const runsDir = await seedNight();
    await seedMemory(runsDir, JSON.stringify([KNOWN_MD5, KNOWN_SHA1]));
    const result = await writeMorningReport({
      env: nurseEnv(),
      runsDir,
      reportsDir: path.join(tmpDir, "reports"),
    });
    const markdown = await fs.readFile(result.markdownPath, "utf8");
    expect(markdown).toContain("## Known, no safe fix");
    expect(markdown).toContain(`- ${KNOWN_MD5.file} (${KNOWN_MD5.rule}): ${KNOWN_MD5.reason} (night ${KNOWN_MD5.nightId})`);
    expect(markdown).toContain(`- ${KNOWN_SHA1.file} (${KNOWN_SHA1.rule}): ${KNOWN_SHA1.reason} (night ${KNOWN_SHA1.nightId})`);
    const html = await fs.readFile(result.htmlPath, "utf8");
    expect(html).toContain("<h2>Known, no safe fix</h2>");
    expect(html).toContain(`<strong>${KNOWN_MD5.file}</strong> (${KNOWN_MD5.rule}): ${KNOWN_MD5.reason} (night ${KNOWN_MD5.nightId})`);
    expect(html).toContain(`<strong>${KNOWN_SHA1.file}</strong> (${KNOWN_SHA1.rule}): ${KNOWN_SHA1.reason} (night ${KNOWN_SHA1.nightId})`);
  });

  it("shows no section when the memory holds nothing, and when it is broken", async () => {
    const runsDir = await seedNight();
    const reportsDir = path.join(tmpDir, "reports");
    // No memory file at all.
    const empty = await writeMorningReport({ env: nurseEnv(), runsDir, reportsDir });
    const emptyMarkdown = await fs.readFile(empty.markdownPath, "utf8");
    const emptyHtml = await fs.readFile(empty.htmlPath, "utf8");
    expect(emptyMarkdown).not.toContain("Known, no safe fix");
    expect(emptyHtml).not.toContain("Known, no safe fix");
    // A broken memory file reads as nothing known, not as a failed report.
    await seedMemory(runsDir, "{ this is not json");
    const broken = await writeMorningReport({ env: nurseEnv(), runsDir, reportsDir });
    expect(await fs.readFile(broken.markdownPath, "utf8")).not.toContain("Known, no safe fix");
    expect(await fs.readFile(broken.htmlPath, "utf8")).not.toContain("Known, no safe fix");
  });

  it("carries the remembered findings through the chart model, and none by default", () => {
    expect(modelWith().knownNoSafeFix).toEqual([]);
    expect(modelWith([KNOWN_MD5]).knownNoSafeFix).toEqual([KNOWN_MD5]);
  });

  it("renders the section in both report renderers from the model alone", () => {
    const markdown = renderMorningMarkdown(modelWith([KNOWN_MD5]));
    expect(markdown).toContain("## Known, no safe fix");
    expect(markdown).toContain(KNOWN_MD5.reason);
    expect(renderMorningMarkdown(modelWith())).not.toContain("Known, no safe fix");
    const html = renderChartHtml(modelWith([KNOWN_MD5, KNOWN_SHA1]));
    expect(html).toContain("Known, no safe fix");
    expect(renderChartHtml(modelWith())).not.toContain("Known, no safe fix");
  });

  it("keeps the known findings out of the short chat card, which never grows a line for them", () => {
    const two = buildChatCard(modelWith([KNOWN_MD5, KNOWN_SHA1]));
    expect(two.text).not.toContain("🧠");
    expect(two.text).not.toContain("known findings");
    expect(two.text).not.toContain("unchanged");
    const one = buildChatCard(modelWith([KNOWN_MD5]));
    expect(one.text).not.toContain("🧠");
    const none = buildChatCard(modelWith());
    expect(none.text).not.toContain("🧠");
    // The findings still reach the reports; only the chat card stays silent about them.
    expect(renderMorningMarkdown(modelWith([KNOWN_MD5]))).toContain("## Known, no safe fix");
  });
});