import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { handleSlack, type SlackDeps } from "../../src/bot/slack.js";
import type { RunCommandFn } from "../../src/bot/discord.js";
import type { GithubClient } from "../../src/bot/github.js";

const SECRET = "test-signing-secret";
const NOW = new Date("2026-12-21T08:00:00.000Z");
const ENV: NodeJS.ProcessEnv = {
  SLACK_SIGNING_SECRET: SECRET,
  SLACK_ALLOWED_USER_IDS: "U1, U2",
};

const GITHUB: GithubClient = {
  latestNightRun: async () => null,
  dispatchNight: async () => {},
  cancelRun: async () => {},
  latestReportText: async () => null,
};

function signature(timestamp: string, body: string): string {
  return `v0=${createHmac("sha256", SECRET).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

function nowSeconds(): string {
  return String(Math.round(NOW.getTime() / 1000));
}

interface RequestOptions {
  /** null leaves the header out. */
  timestamp?: string | null;
  signature?: string | null;
}

function makeRequest(body: string, options: RequestOptions = {}): Request {
  const timestamp = options.timestamp === undefined ? nowSeconds() : options.timestamp;
  const value =
    options.signature === undefined ? signature(timestamp ?? nowSeconds(), body) : options.signature;
  const headers: Record<string, string> = {
    "content-type": "application/x-www-form-urlencoded",
  };
  if (timestamp !== null) headers["x-slack-request-timestamp"] = timestamp;
  if (value !== null) headers["x-slack-signature"] = value;
  return new Request("https://lazarus.test/api/slack", { method: "POST", headers, body });
}

function deps(runCommand: RunCommandFn): SlackDeps {
  return { github: GITHUB, now: () => NOW, runCommand };
}

function fakeRunCommand(): RunCommandFn {
  return vi.fn(async (name, args, ctx) => ({ text: `${name}|${args.join(",")}|${ctx.userId}` }));
}

describe("handleSlack signature", () => {
  it("runs the command with the words it parsed", async () => {
    const runCommand = fakeRunCommand();
    const body = "text=goodnight%205&user_id=U1";

    const response = await handleSlack(makeRequest(body), ENV, deps(runCommand));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      response_type: "in_channel",
      text: "goodnight|5|U1",
    });
    expect(runCommand).toHaveBeenCalledWith(
      "goodnight",
      ["5"],
      expect.objectContaining({ userId: "U1", allowedUserIds: new Set(["U1", "U2"]) }),
    );
  });

  it("answers status when the text is empty", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleSlack(makeRequest("text=&user_id=U1"), ENV, deps(runCommand));

    expect(await response.json()).toEqual({
      response_type: "in_channel",
      text: "status||U1",
    });
    expect(runCommand).toHaveBeenCalledWith("status", [], expect.objectContaining({ userId: "U1" }));
  });

  it("refuses a signature that does not match", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleSlack(
      makeRequest("text=status", { signature: `v0=${"ab".repeat(32)}` }),
      ENV,
      deps(runCommand),
    );

    expect(response.status).toBe(401);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a missing signature header", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleSlack(
      makeRequest("text=status", { signature: null }),
      ENV,
      deps(runCommand),
    );

    expect(response.status).toBe(401);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a timestamp more than five minutes old", async () => {
    const runCommand = fakeRunCommand();
    const old = String(Math.round(NOW.getTime() / 1000) - 10 * 60);

    const response = await handleSlack(makeRequest("text=status", { timestamp: old }), ENV, deps(runCommand));

    expect(response.status).toBe(401);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a timestamp that is not a number", async () => {
    const response = await handleSlack(
      makeRequest("text=status", { timestamp: "yesterday" }),
      ENV,
      deps(fakeRunCommand()),
    );

    expect(response.status).toBe(401);
  });

  it("refuses when no signing secret is configured", async () => {
    const response = await handleSlack(
      makeRequest("text=status"),
      {},
      deps(fakeRunCommand()),
    );

    expect(response.status).toBe(401);
  });

  it("answers 500 without the failure text when the command runner breaks", async () => {
    const runCommand: RunCommandFn = vi.fn(async () => {
      throw new Error("signing secret leaked");
    });

    const response = await handleSlack(makeRequest("text=status"), ENV, deps(runCommand));

    expect(response.status).toBe(500);
    const body = (await response.json()) as { text: string };
    expect(body.text).toBe("Lazarus could not answer just now.");
    expect(JSON.stringify(body)).not.toContain("signing secret leaked");
  });
});
