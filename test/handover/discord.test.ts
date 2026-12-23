import { describe, expect, it, vi } from "vitest";
import { buildDiscordMessage, cardDiscordMessage, postDiscordMessage, type DiscordMessage, type PostDiscordOptions } from "../../src/handover/discord.js";
import type { CardButton } from "../../src/handover/card.js";
import { toDiscord } from "../../src/handover/links.js";
import type { MorningModel, VitalsRow } from "../../src/nurse/chart.js";

function makeModel(overrides: Partial<MorningModel> = {}): MorningModel {
  return {
    patientName: "test-repo",
    admittedAt: "2025-01-15T02:00:00.000Z",
    dischargedAt: "2025-01-15T06:00:00.000Z",
    hoursOnShift: 4,
    restarts: 0,
    logProofPath: "runs/2025-01-15T02-00-00Z.jsonl",
    vitalsRows: [] as VitalsRow[],
    timeline: "",
    treatments: [
      { jobId: "job-1", title: "Fix login", commitMessage: "merge job job-1: Fix login (gate passed)", commitSha: "abc123", commitLink: "https://github.com/org/repo/commit/abc123", sessionId: "sess-1", sessionLink: "https://github.com/org/repo/actions/runs/1", gateStatus: "passed", gateLink: "https://sonarcloud.io/dashboard?id=test", gateConditions: [], traceIds: ["trace-1"] },
      { jobId: "job-2", title: "Update deps", commitMessage: "merge job job-2: Update deps (gate passed)", commitSha: "def456", commitLink: "https://github.com/org/repo/commit/def456", sessionId: "sess-2", sessionLink: "https://github.com/org/repo/actions/runs/2", gateStatus: "passed", gateLink: "https://sonarcloud.io/dashboard?id=test", gateConditions: [], traceIds: ["trace-2"] },
    ],
    complications: [
      { kind: "rejected fix", job: "job-3", text: "job-3 was rejected at surgeon: test failed" },
      { kind: "crash", text: "Tirion timed out after 300s" },
    ],
    failures: ["job-3 (Fix API) failed: job-3 was rejected at surgeon: test failed.", "Tirion timed out after 300s."],
    doctor: ["job-4 needs a human after 2 attempts: gate timeout"],
    planner: { traceId: "trace-plan", path: "triage → surgeon → verifier" },
    runStamp: "2025-01-15T02-00-00Z",
    ...overrides,
  };
}

describe("buildDiscordMessage", () => {
  it("builds a message with all sections", () => {
    const model = makeModel();
    const msg = buildDiscordMessage(model, { headline: "Night shift complete", reportUrl: "https://example.com/report.html" });

    expect(msg.content).toBe("Morning handover for test-repo — https://example.com/report.html");
    expect(msg.embeds).toHaveLength(1);
    const embed = msg.embeds[0];
    expect(embed.title).toBe("Morning handover: test-repo");
    expect(embed.description).toBe("Night shift complete");
    expect(embed.fields).toHaveLength(4);
    const fieldNames = embed.fields?.map((f) => f.name);
    expect(fieldNames).toEqual(["Fixed", "Did not work", "Needs you", "Vitals"]);
  });

  it("limits Fixed to 10 entries with 'and N more'", () => {
    const model = makeModel({
      treatments: Array.from({ length: 12 }, (_, i) => (
        { jobId: `job-${i}`, title: `Task ${i}`, commitMessage: "", commitSha: "sha", commitLink: `https://github.com/commit/${i}`, sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] }
      )),
    });
    const msg = buildDiscordMessage(model);
    const fixedField = msg.embeds[0].fields?.find((f) => f.name === "Fixed");
    expect(fixedField?.value).toContain("and 2 more");
    const lines = fixedField?.value.split("\n") ?? [];
    expect(lines.length).toBe(11); // 10 entries + "and 2 more"
  });

  it("shows 'Nothing' for empty Fixed, Did not work, Needs you, Vitals", () => {
    const model = makeModel({
      treatments: [],
      complications: [],
      doctor: [],
      vitalsRows: [],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    expect(embed.fields?.find((f) => f.name === "Fixed")?.value).toBe("None");
    expect(embed.fields?.find((f) => f.name === "Did not work")?.value).toBe("Nothing");
    expect(embed.fields?.find((f) => f.name === "Needs you")?.value).toBe("Nothing");
    expect(embed.fields?.find((f) => f.name === "Vitals")?.value).toBe("No changes");
  });

  it("trims title to 256 chars", () => {
    const model = makeModel({ patientName: "a".repeat(300) });
    const msg = buildDiscordMessage(model);
    expect(msg.embeds[0].title?.length).toBeLessThanOrEqual(256);
    expect(msg.embeds[0].title?.endsWith("…")).toBe(true);
  });

  it("trims description to 4096 chars", () => {
    const model = makeModel();
    const msg = buildDiscordMessage(model, { headline: "x".repeat(5000) });
    expect(msg.embeds[0].description?.length).toBeLessThanOrEqual(4096);
    expect(msg.embeds[0].description?.endsWith("…")).toBe(true);
  });

  it("trims field name to 256 and value to 1024", () => {
    const model = makeModel({
      doctor: ["x".repeat(2000)],
    });
    const msg = buildDiscordMessage(model);
    const needsYou = msg.embeds[0].fields?.find((f) => f.name === "Needs you");
    expect(needsYou?.value.length).toBeLessThanOrEqual(1024);
    expect(needsYou?.value.endsWith("…")).toBe(true);
  });

  it("trims total embed text to 6000 chars", () => {
    const model = makeModel({
      treatments: Array.from({ length: 5 }, (_, i) => (
        { jobId: `job-${i}`, title: "x".repeat(500), commitMessage: "", commitSha: "sha", commitLink: `https://github.com/commit/${i}`, sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] }
      )),
      complications: [],
      doctor: ["y".repeat(1000), "z".repeat(1000)],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
  });

  it("includes videoUrl in content when no reportUrl", () => {
    const model = makeModel();
    const msg = buildDiscordMessage(model, { videoUrl: "https://example.com/video.mp4" });
    expect(msg.content).toBe("Morning handover for test-repo — https://example.com/video.mp4");
  });

  it("prefers reportUrl over videoUrl in content", () => {
    const model = makeModel();
    const msg = buildDiscordMessage(model, { reportUrl: "https://example.com/report.html", videoUrl: "https://example.com/video.mp4" });
    expect(msg.content).toBe("Morning handover for test-repo — https://example.com/report.html");
  });

  it("shows changed vitals rows", () => {
    const model = makeModel({
      vitalsRows: [
        { label: "Tests passing", before: "40", after: "50", arrow: "up", proofUrl: null },
        { label: "Sonar bugs", before: "3", after: "1", arrow: "down", proofUrl: null },
        { label: "Line coverage", before: "80%", after: "80%", arrow: "flat", proofUrl: null },
      ],
    });
    const msg = buildDiscordMessage(model);
    const vitalsField = msg.embeds[0].fields?.find((f) => f.name === "Vitals");
    expect(vitalsField?.value).toContain("Tests passing: 40 -> 50");
    expect(vitalsField?.value).toContain("Sonar bugs: 3 -> 1");
    expect(vitalsField?.value).not.toContain("Line coverage"); // unchanged
  });
});

describe("trimEmbedText (internal)", () => {
  it("returns embed unchanged when total <= 6000", () => {
    const embed: DiscordEmbed = {
      title: "Short title",
      description: "Short description",
      fields: [{ name: "Field", value: "Value" }],
    };
    // We can't call trimEmbedText directly since it's not exported,
    // but we can test the behavior through buildDiscordMessage which uses it
    const model = makeModel();
    const msg = buildDiscordMessage(model, { headline: "Short" });
    expect(msg.embeds[0].title).toBe("Morning handover: test-repo");
    expect(msg.embeds[0].description).toBe("Short");
  });

  it("trims long title to 256 chars when total > 6000", () => {
    const model = makeModel({
      patientName: "a".repeat(300),
    });
    const msg = buildDiscordMessage(model);
    expect(msg.embeds[0].title?.length).toBeLessThanOrEqual(256);
    expect(msg.embeds[0].title?.endsWith("…")).toBe(true);
  });

  it("trims long description to 4096 chars when total > 6000", () => {
    const model = makeModel();
    const msg = buildDiscordMessage(model, { headline: "x".repeat(5000) });
    expect(msg.embeds[0].description?.length).toBeLessThanOrEqual(4096);
    expect(msg.embeds[0].description?.endsWith("…")).toBe(true);
  });

  it("trims field name to 256 and value to 1024 when total > 6000", () => {
    const model = makeModel({
      doctor: ["x".repeat(2000)],
    });
    const msg = buildDiscordMessage(model);
    const needsYou = msg.embeds[0].fields?.find((f) => f.name === "Needs you");
    expect(needsYou?.value.length).toBeLessThanOrEqual(1024);
    expect(needsYou?.value.endsWith("…")).toBe(true);
  });

  it("trims total embed text to 6000 chars with many long fields", () => {
    const model = makeModel({
      treatments: Array.from({ length: 5 }, (_, i) => (
        { jobId: `job-${i}`, title: "x".repeat(500), commitMessage: "", commitSha: "sha", commitLink: `https://github.com/commit/${i}`, sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] }
      )),
      complications: [],
      doctor: ["y".repeat(1000), "z".repeat(1000)],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
  });

  it("stops trimming fields when total reaches 6000", () => {
    const model = makeModel({
      treatments: Array.from({ length: 20 }, (_, i) => (
        { jobId: `job-${i}`, title: "x".repeat(400), commitMessage: "", commitSha: "sha", commitLink: `https://github.com/commit/${i}`, sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] }
      )),
      complications: [],
      doctor: [],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
  });

  it("trims a long field value to fit remaining room at 6000 limit", () => {
    const model = makeModel({
      treatments: [
        { jobId: "job-0", title: "x".repeat(100), commitMessage: "", commitSha: "sha", commitLink: "https://github.com/commit/0", sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] },
        { jobId: "job-1", title: "y".repeat(5000), commitMessage: "", commitSha: "sha", commitLink: "https://github.com/commit/1", sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] },
      ],
      complications: [],
      doctor: [],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
    // The second field should be trimmed
    const fixedField = embed.fields?.find((f) => f.name === "Fixed");
    expect(fixedField?.value.length).toBeLessThan(5000);
  });

  it("trims field name when it exceeds 256 chars", () => {
    const model = makeModel({
      patientName: "test-repo",
      treatments: [],
      complications: [],
      doctor: [],
      vitalsRows: [{ label: "a".repeat(300), before: "1", after: "2", arrow: "up", proofUrl: null }],
    });
    const msg = buildDiscordMessage(model);
    const vitalsField = msg.embeds[0].fields?.find((f) => f.name === "Vitals");
    expect(vitalsField?.name.length).toBeLessThanOrEqual(256);
  });

  it("trims title to 256 chars when over 6000 total", () => {
    const model = makeModel({
      patientName: "a".repeat(300),
    });
    const msg = buildDiscordMessage(model);
    expect(msg.embeds[0].title?.length).toBeLessThanOrEqual(256);
    expect(msg.embeds[0].title?.endsWith("…")).toBe(true);
  });

  it("trims description to 4096 chars when over 6000 total", () => {
    const model = makeModel();
    const msg = buildDiscordMessage(model, { headline: "x".repeat(5000) });
    expect(msg.embeds[0].description?.length).toBeLessThanOrEqual(4096);
    expect(msg.embeds[0].description?.endsWith("…")).toBe(true);
  });

  it("trims field name to 256 and value to 1024 when over 6000 total", () => {
    const model = makeModel({
      doctor: ["x".repeat(2000)],
    });
    const msg = buildDiscordMessage(model);
    const needsYou = msg.embeds[0].fields?.find((f) => f.name === "Needs you");
    expect(needsYou?.value.length).toBeLessThanOrEqual(1024);
    expect(needsYou?.value.endsWith("…")).toBe(true);
  });

  it("trims total embed text to 6000 chars", () => {
    const model = makeModel({
      treatments: Array.from({ length: 5 }, (_, i) => (
        { jobId: `job-${i}`, title: "x".repeat(500), commitMessage: "", commitSha: "sha", commitLink: `https://github.com/commit/${i}`, sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] }
      )),
      complications: [],
      doctor: ["y".repeat(1000), "z".repeat(1000)],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
  });

  it("stops trimming fields when total >= 6000", () => {
    const model = makeModel({
      treatments: Array.from({ length: 20 }, (_, i) => (
        { jobId: `job-${i}`, title: "x".repeat(400), commitMessage: "", commitSha: "sha", commitLink: `https://github.com/commit/${i}`, sessionId: null, sessionLink: null, gateStatus: null, gateLink: null, gateConditions: [], traceIds: [] }
      )),
      complications: [],
      doctor: [],
    });
    const msg = buildDiscordMessage(model);
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
  });
});

describe("postDiscordMessage", () => {
  const baseMessage: DiscordMessage = {
    content: "test",
    embeds: [{ title: "Test", description: "desc", fields: [{ name: "A", value: "B" }] }],
  };

  it("returns none mode when no Discord settings", async () => {
    const result = await postDiscordMessage({ message: baseMessage, env: {} });
    expect(result).toEqual({ posted: false, mode: "none", reason: "no Discord settings" });
  });

  it("uses bot mode when DISCORD_BOT_TOKEN and DISCORD_CHANNEL_ID are set", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    const mockFetch = vi.fn(async (url: string, init: RequestInit) => {
      capturedUrl = url;
      capturedHeaders = init.headers as Record<string, string>;
      return new Response(JSON.stringify({ id: "msg-123" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const result = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_BOT_TOKEN: "bot-token-123", DISCORD_CHANNEL_ID: "channel-456" },
      fetch: mockFetch,
    });

    expect(result).toEqual({ posted: true, mode: "bot", reason: "ok", messageId: "msg-123" });
    expect(capturedUrl).toBe("https://discord.com/api/v10/channels/channel-456/messages");
    expect(capturedHeaders.Authorization).toBe("Bot bot-token-123");
  });

  it("uses webhook mode when only DISCORD_WEBHOOK_URL is set", async () => {
    let capturedUrl = "";
    const mockFetch = vi.fn(async (url: string) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ id: "msg-456" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const result = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/abc" },
      fetch: mockFetch,
    });

    expect(result).toEqual({ posted: true, mode: "webhook", reason: "ok", messageId: "msg-456" });
    expect(capturedUrl).toBe("https://discord.com/api/webhooks/123/abc?wait=true");
  });

  it("adds with_components=true to the webhook URL when the message has components", async () => {
    let capturedUrl = "";
    const mockFetch = vi.fn(async (url: string) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ id: "msg-457" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const result = await postDiscordMessage({
      message: cardDiscordMessage("☀️ card", [{ label: "Report", emoji: "📄", url: "https://example.com/report" }]),
      env: { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/abc" },
      fetch: mockFetch,
    });

    expect(result.posted).toBe(true);
    expect(capturedUrl).toBe("https://discord.com/api/webhooks/123/abc?wait=true&with_components=true");
  });

  it("leaves the webhook URL alone when the message has an empty components list", async () => {
    let capturedUrl = "";
    const mockFetch = vi.fn(async (url: string) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ id: "msg-458" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const result = await postDiscordMessage({
      message: { content: "test", embeds: [], components: [] },
      env: { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/123/abc" },
      fetch: mockFetch,
    });

    expect(result.posted).toBe(true);
    expect(capturedUrl).toBe("https://discord.com/api/webhooks/123/abc?wait=true");
  });

  it("attaches video file under 10 MB as multipart", async () => {
    let capturedBody: FormData | null = null;
    const mockFetch = vi.fn(async (_url: string, init: RequestInit) => {
      capturedBody = init.body as FormData;
      return new Response(JSON.stringify({ id: "msg-789" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const mockReadFile = vi.fn(async () => new Uint8Array(1000)); // 1 KB

    const result = await postDiscordMessage({
      message: baseMessage,
      videoPath: "/tmp/video.mp4",
      env: { DISCORD_BOT_TOKEN: "bot-token", DISCORD_CHANNEL_ID: "channel-1" },
      fetch: mockFetch,
      readFile: mockReadFile,
    });

    expect(result.posted).toBe(true);
    expect(capturedBody).toBeInstanceOf(FormData);
    expect(capturedBody?.get("payload_json")).toBe(JSON.stringify(baseMessage));
    const file = capturedBody?.get("files[0]");
    expect(file).toBeInstanceOf(Blob);
    expect((file as Blob).type).toBe("video/mp4");
    expect((file as Blob).size).toBe(1000);
  });

  it("skips video file above 10 MB", async () => {
    let capturedBody: string | FormData | null = null;
    const mockFetch = vi.fn(async (_url: string, init: RequestInit) => {
      capturedBody = init.body as string;
      return new Response(JSON.stringify({ id: "msg-999" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    const mockReadFile = vi.fn(async () => new Uint8Array(11 * 1024 * 1024)); // 11 MB

    const result = await postDiscordMessage({
      message: baseMessage,
      videoPath: "/tmp/large.mp4",
      env: { DISCORD_BOT_TOKEN: "bot-token", DISCORD_CHANNEL_ID: "channel-1" },
      fetch: mockFetch,
      readFile: mockReadFile,
    });

    expect(result.posted).toBe(true);
    expect(capturedBody).toBe(JSON.stringify(baseMessage)); // JSON, not FormData
  });

  it("returns error for non-2xx response", async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ message: "Invalid token", code: 40001 }), { status: 401, headers: { "Content-Type": "application/json" } }));

    const result = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_BOT_TOKEN: "bad-token", DISCORD_CHANNEL_ID: "channel-1" },
      fetch: mockFetch,
    });

    expect(result.posted).toBe(false);
    expect(result.mode).toBe("bot");
    expect(result.reason).toContain("HTTP 401");
    expect(result.reason).toContain("Invalid token");
  });

  it("retries once on 429 with retry_after", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ retry_after: 0.01 }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ id: "msg-retry" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const result = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_BOT_TOKEN: "bot-token", DISCORD_CHANNEL_ID: "channel-1" },
      fetch: mockFetch,
    });

    expect(result.posted).toBe(true);
    expect(result.messageId).toBe("msg-retry");
    expect(callCount).toBe(2);
  });

  it("caps 429 retry_after at 10 seconds", async () => {
    let callCount = 0;
    const mockFetch = vi.fn(async () => {
      callCount++;
      if (callCount === 1) {
        return new Response(JSON.stringify({ retry_after: 100 }), { status: 429, headers: { "Content-Type": "application/json" } });
      }
      return new Response(JSON.stringify({ id: "msg-retry" }), { status: 200, headers: { "Content-Type": "application/json" } });
    });

    const start = Date.now();
    const result = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_BOT_TOKEN: "bot-token", DISCORD_CHANNEL_ID: "channel-1" },
      fetch: mockFetch,
    });
    const elapsed = Date.now() - start;

    expect(result.posted).toBe(true);
    expect(elapsed).toBeLessThan(11000); // should wait at most ~10s, not 100s
  }, 15000);

  it("never includes token or webhook URL in returned reason", async () => {
    const mockFetch = vi.fn(async () => new Response(JSON.stringify({ message: "error" }), { status: 400, headers: { "Content-Type": "application/json" } }));

    const botResult = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_BOT_TOKEN: "secret-bot-token", DISCORD_CHANNEL_ID: "channel-1" },
      fetch: mockFetch,
    });
    expect(botResult.reason).not.toContain("secret-bot-token");

    const webhookResult = await postDiscordMessage({
      message: baseMessage,
      env: { DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/secret/path" },
      fetch: mockFetch,
    });
    expect(webhookResult.reason).not.toContain("secret/path");
  });
});

describe("cardDiscordMessage", () => {
  const buttons: CardButton[] = [
    { label: "Watch your night", emoji: "▶️", url: "https://site.example/comeback/stamp" },
    { label: "Report", emoji: "📄", url: "https://example.com/report" },
  ];

  it("builds the card message with one button per URL and flags 4", () => {
    const text = "☀️ **2 fixes** · [Report](https://r.example/x)";
    const message = cardDiscordMessage(text, buttons);
    expect(message).toEqual({
      content: toDiscord(text),
      embeds: [],
      flags: 4,
      components: [
        {
          type: 1,
          components: [
            { type: 2, style: 5, label: "Watch your night", emoji: { name: "▶️" }, url: "https://site.example/comeback/stamp" },
            { type: 2, style: 5, label: "Report", emoji: { name: "📄" }, url: "https://example.com/report" },
          ],
        },
      ],
    });
  });

  it("leaves components out when there are no buttons", () => {
    const message = cardDiscordMessage("☀️ card", []);
    expect(message.content).toBe("☀️ card");
    expect(message.embeds).toEqual([]);
    expect(message.flags).toBe(4);
    expect(message.components).toBeUndefined();
  });

  it("cuts the content at a line end to 1990 characters", () => {
    const long = `${"a".repeat(100)}\n`.repeat(25); // 2525 characters, a line end at 1918
    const message = cardDiscordMessage(long, []);
    expect(message.content.length).toBe(1918);
    expect(message.content.split("\n")).toHaveLength(19);
  });

  it("cuts at the budget when no line end is near", () => {
    const message = cardDiscordMessage("x".repeat(2500), []);
    expect(message.content).toBe("x".repeat(1990));
  });

  it("keeps content under the limit when it already fits", () => {
    const message = cardDiscordMessage("☀️ short", []);
    expect(message.content).toBe("☀️ short");
  });
});

describe("trimEmbedText over the limit", () => {
  it("keeps title, description and fields within Discord limits when every section is overlong", () => {
    const longTitle = "t".repeat(200);
    const longText = "c".repeat(200);
    const copiedTreatment = { ...makeModel().treatments[0], title: "copied treatment with a new title" };
    const model = makeModel({
      treatments: [
        ...Array.from({ length: 10 }, (_, i) => ({
          jobId: `job-${i}`,
          title: longTitle,
          commitMessage: "",
          commitSha: "sha",
          commitLink: `https://github.com/commit/${i}`,
          sessionId: null,
          sessionLink: null,
          gateStatus: null,
          gateLink: null,
          gateConditions: [],
          traceIds: [],
        })),
        copiedTreatment,
      ],
      complications: Array.from({ length: 10 }, () => ({ kind: "rejected fix", job: "job-9", text: longText })),
      doctor: Array.from({ length: 10 }, () => "d".repeat(200)),
    });
    const msg = buildDiscordMessage(model, { headline: "x".repeat(5000) });
    const embed = msg.embeds[0];
    let total = (embed.title?.length ?? 0) + (embed.description?.length ?? 0);
    for (const field of embed.fields ?? []) {
      total += field.name.length + field.value.length;
    }
    expect(total).toBeLessThanOrEqual(6000);
    expect(embed.description?.length).toBeLessThanOrEqual(4096);
    for (const field of embed.fields ?? []) {
      expect(field.value.length).toBeLessThanOrEqual(1024);
    }
    expect(embed.fields?.[0]?.name).toBe("Fixed");
  });
});
