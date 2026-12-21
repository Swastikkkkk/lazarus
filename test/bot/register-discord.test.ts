import { describe, expect, it, vi } from "vitest";
import {
  DISCORD_COMMANDS,
  registerDiscordCommands,
} from "../../src/bot/register-discord.js";

const APP_ID = "1234567890";
const TOKEN = "Bot.token_value_never_printed";
const ENV: NodeJS.ProcessEnv = { DISCORD_APP_ID: APP_ID, DISCORD_BOT_TOKEN: TOKEN };
const URL = `https://discord.com/api/v10/applications/${APP_ID}/commands`;

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

function fakeFetch(status: number) {
  const requests: CapturedRequest[] = [];
  const fetchImpl = vi.fn(async (url: unknown, init: RequestInit | undefined) => {
    requests.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    return new Response(JSON.stringify([]), { status, headers: { "Content-Type": "application/json" } });
  });
  return { fetch: fetchImpl as unknown as typeof fetch, requests };
}

function sink(): { write(text: string): unknown; text(): string } {
  const lines: string[] = [];
  return { write: (text: string) => lines.push(text), text: () => lines.join("") };
}

describe("registerDiscordCommands", () => {
  it("PUTs the four commands with the shape Discord wants", async () => {
    const { fetch, requests } = fakeFetch(200);

    const exit = await registerDiscordCommands({ env: ENV, fetch });

    expect(exit).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toBe(URL);
    expect(requests[0].method).toBe("PUT");
    expect(requests[0].headers["Authorization"]).toBe(`Bot ${TOKEN}`);
    expect(JSON.parse(requests[0].body ?? "{}")).toEqual([
      { name: "status", description: "Where the night crew is now" },
      { name: "report", description: "Last morning report" },
      {
        name: "goodnight",
        description: "Start a night",
        options: [
          {
            name: "hours",
            description: "How long the night runs",
            type: 4,
            required: false,
            min_value: 1,
            max_value: 7,
          },
        ],
      },
      { name: "wakeup", description: "Stop the running night" },
    ]);
  });

  it("prints every command name with the status, and never the token", async () => {
    const { fetch } = fakeFetch(200);
    const stdout = sink();
    const stderr = sink();

    await registerDiscordCommands({ env: ENV, fetch, stdout, stderr });

    expect(stdout.text()).toBe(
      "status: 200\nreport: 200\ngoodnight: 200\nwakeup: 200\n",
    );
    expect(stdout.text()).not.toContain(TOKEN);
    expect(stderr.text()).toBe("");
  });

  it("prints the refused status and exits 1 without printing the token", async () => {
    const { fetch } = fakeFetch(403);
    const stdout = sink();
    const stderr = sink();

    const exit = await registerDiscordCommands({ env: ENV, fetch, stdout, stderr });

    expect(exit).toBe(1);
    expect(stdout.text()).toBe("status: 403\nreport: 403\ngoodnight: 403\nwakeup: 403\n");
    expect(stdout.text()).not.toContain(TOKEN);
  });

  it("says nothing about the token when Discord does not answer", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error(`connect failed to ${TOKEN}`);
    });
    const stdout = sink();
    const stderr = sink();

    const exit = await registerDiscordCommands({
      env: ENV,
      fetch: fetchImpl as unknown as typeof fetch,
      stdout,
      stderr,
    });

    expect(exit).toBe(1);
    expect(stderr.text()).not.toContain(TOKEN);
    expect(stderr.text()).toContain("Discord did not answer");
  });

  it("stops before any request when the settings are missing", async () => {
    const { fetch, requests } = fakeFetch(200);
    const stderr = sink();

    const exit = await registerDiscordCommands({
      env: { DISCORD_APP_ID: APP_ID },
      fetch,
      stderr,
    });

    expect(exit).toBe(1);
    expect(requests).toHaveLength(0);
    expect(stderr.text()).toContain("DISCORD_APP_ID and DISCORD_BOT_TOKEN");
  });

  it("describes the four commands the bot answers", () => {
    expect(DISCORD_COMMANDS.map((command) => command.name)).toEqual([
      "status",
      "report",
      "goodnight",
      "wakeup",
    ]);
  });
});
