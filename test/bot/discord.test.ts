import { generateKeyPairSync, sign } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { handleDiscord, type RunCommandFn } from "../../src/bot/discord.js";
import type { GithubClient } from "../../src/bot/github.js";

/** A real Ed25519 pair, made here: the handler verifies what this signs. */
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
/** Discord's public key is the raw 32 bytes of the JWK x value, in hex. */
const PUBLIC_KEY = Buffer.from(
  (publicKey.export({ format: "jwk" }) as { x: string }).x,
  "base64url",
).toString("hex");

const ENV: NodeJS.ProcessEnv = {
  DISCORD_PUBLIC_KEY: PUBLIC_KEY,
  DISCORD_ALLOWED_USER_IDS: "owner-1, owner-2",
};
const TIMESTAMP = "1766304000";

const GITHUB: GithubClient = {
  latestNightRun: async () => null,
  dispatchNight: async () => {},
  cancelRun: async () => {},
  latestReportText: async () => null,
};

function signature(timestamp: string, body: string): string {
  return sign(null, Buffer.from(`${timestamp}${body}`), privateKey).toString("hex");
}

interface RequestOptions {
  /** null leaves the header out. */
  timestamp?: string | null;
  signature?: string | null;
}

function makeRequest(body: string, options: RequestOptions = {}): Request {
  const timestamp = options.timestamp === undefined ? TIMESTAMP : options.timestamp;
  const value =
    options.signature === undefined ? signature(timestamp ?? TIMESTAMP, body) : options.signature;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (timestamp !== null) headers["x-signature-timestamp"] = timestamp;
  if (value !== null) headers["x-signature-ed25519"] = value;
  return new Request("https://lazarus.test/api/discord", { method: "POST", headers, body });
}

function fakeRunCommand(): RunCommandFn {
  return vi.fn(async (name, args, ctx) => ({ text: `${name}|${args.join(",")}|${ctx.userId}` }));
}

function command(name: string, extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ type: 2, data: { name }, ...extra });
}

describe("handleDiscord signature", () => {
  it("answers a PING without running any command", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleDiscord(makeRequest(JSON.stringify({ type: 1 })), ENV, {
      github: GITHUB,
      runCommand,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ type: 1 });
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a signature that does not match", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleDiscord(
      makeRequest(command("status"), { signature: "ab".repeat(32) }),
      ENV,
      { github: GITHUB, runCommand },
    );

    expect(response.status).toBe(401);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a missing signature header", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleDiscord(makeRequest(command("status"), { signature: null }), ENV, {
      github: GITHUB,
      runCommand,
    });

    expect(response.status).toBe(401);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses a missing timestamp header", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleDiscord(
      makeRequest(command("status"), { timestamp: null }),
      ENV,
      { github: GITHUB, runCommand },
    );

    expect(response.status).toBe(401);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("refuses when no public key is configured", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleDiscord(makeRequest(JSON.stringify({ type: 1 })), {}, {
      github: GITHUB,
      runCommand,
    });

    expect(response.status).toBe(401);
  });

  it("refuses a public key that is not 64 hex characters", async () => {
    const response = await handleDiscord(
      makeRequest(JSON.stringify({ type: 1 })),
      { DISCORD_PUBLIC_KEY: "nope" },
      { github: GITHUB, runCommand: fakeRunCommand() },
    );

    expect(response.status).toBe(401);
  });
});

describe("handleDiscord interactions", () => {
  it("runs a command with its hours option, its sender and the allowed ids", async () => {
    const runCommand = fakeRunCommand();
    const body = command("goodnight", {
      data: { name: "goodnight", options: [{ name: "hours", value: 3 }] },
      member: { user: { id: "owner-1" } },
    });

    const response = await handleDiscord(makeRequest(body), ENV, { github: GITHUB, runCommand });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      type: 4,
      data: { content: "goodnight|3|owner-1" },
    });
    expect(runCommand).toHaveBeenCalledWith(
      "goodnight",
      ["3"],
      expect.objectContaining({ userId: "owner-1", allowedUserIds: new Set(["owner-1", "owner-2"]) }),
    );
  });

  it("takes the sender from user.id when there is no member", async () => {
    const runCommand = fakeRunCommand();
    const body = JSON.stringify({ type: 2, data: { name: "status" }, user: { id: "user-9" } });

    const response = await handleDiscord(makeRequest(body), ENV, { github: GITHUB, runCommand });

    expect(await response.json()).toEqual({ type: 4, data: { content: "status||user-9" } });
    expect(runCommand).toHaveBeenCalledWith(
      "status",
      [],
      expect.objectContaining({ userId: "user-9" }),
    );
  });

  it("ignores an hours option that is not a number", async () => {
    const runCommand = fakeRunCommand();
    const body = command("goodnight", {
      data: { name: "goodnight", options: [{ name: "hours", value: "many" }] },
      user: { id: "owner-1" },
    });

    await handleDiscord(makeRequest(body), ENV, { github: GITHUB, runCommand });

    expect(runCommand).toHaveBeenCalledWith("goodnight", [], expect.anything());
  });

  it("answers 400 for an unknown type", async () => {
    const runCommand = fakeRunCommand();

    const response = await handleDiscord(makeRequest(JSON.stringify({ type: 3 })), ENV, {
      github: GITHUB,
      runCommand,
    });

    expect(response.status).toBe(400);
    expect(runCommand).not.toHaveBeenCalled();
  });

  it("answers 400 for a body that is not JSON", async () => {
    const response = await handleDiscord(makeRequest("not json at all"), ENV, {
      github: GITHUB,
      runCommand: fakeRunCommand(),
    });

    expect(response.status).toBe(400);
  });

  it("answers 400 when the interaction carries no command name", async () => {
    const response = await handleDiscord(makeRequest(JSON.stringify({ type: 2, data: {} })), ENV, {
      github: GITHUB,
      runCommand: fakeRunCommand(),
    });

    expect(response.status).toBe(400);
  });

  it("answers 500 without the failure text when the command runner breaks", async () => {
    const runCommand: RunCommandFn = vi.fn(async () => {
      throw new Error("token ghp_super_secret");
    });

    const response = await handleDiscord(makeRequest(command("status")), ENV, {
      github: GITHUB,
      runCommand,
    });

    expect(response.status).toBe(500);
    const body = (await response.json()) as { data: { content: string } };
    expect(body.data.content).toBe("Lazarus could not answer just now.");
    expect(JSON.stringify(body)).not.toContain("ghp_super_secret");
  });
});
