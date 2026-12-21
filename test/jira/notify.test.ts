import { afterEach, describe, expect, it, vi } from "vitest";
import { createJiraNotifier, formatLine } from "../../src/jira/notify.js";

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

interface FakeAnswer {
  status?: number;
  /** Reject with this error instead of answering. */
  error?: unknown;
  /** Never answer on its own: only the abort signal settles the request. */
  hang?: boolean;
}

/** A fetch fake that answers from a queue and records every request. */
function fakeFetch(answers: FakeAnswer[]): { fetch: typeof fetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const queue = [...answers];
  const fetchImpl = vi.fn(async (url: unknown, init: RequestInit | undefined) => {
    requests.push({
      url: String(url),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : undefined,
    });
    const answer = queue.shift() ?? { status: 200 };
    if (answer.hang) {
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }
    if (answer.error !== undefined) throw answer.error;
    const status = answer.status ?? 200;
    return new Response(JSON.stringify({ ok: true }), { status });
  });
  return { fetch: fetchImpl as unknown as typeof fetch, requests };
}

const DISCORD_URL = "https://discord.example/webhooks/discord-secret-token";
const SLACK_URL = "https://slack.example/webhooks/slack-secret-token";

const ENV: NodeJS.ProcessEnv = {
  JIRA_CHAT_UPDATES: "1",
  DISCORD_WEBHOOK_URL: DISCORD_URL,
  SLACK_WEBHOOK_URL: SLACK_URL,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("createJiraNotifier gating", () => {
  it("returns null when JIRA_CHAT_UPDATES is not set", () => {
    const { JIRA_CHAT_UPDATES, ...rest } = ENV;
    void JIRA_CHAT_UPDATES;
    const notifier = createJiraNotifier({ env: rest, fetch: fakeFetch([]).fetch });
    expect(notifier).toBeNull();
  });

  it("returns null when JIRA_CHAT_UPDATES is not \"1\"", () => {
    for (const value of ["0", "true", "yes", ""] as const) {
      const notifier = createJiraNotifier({
        env: { ...ENV, JIRA_CHAT_UPDATES: value },
        fetch: fakeFetch([]).fetch,
      });
      expect(notifier).toBeNull();
    }
  });

  it("returns null when no webhook URL is set", () => {
    const fetchImpl = fakeFetch([]).fetch;
    expect(
      createJiraNotifier({ env: { JIRA_CHAT_UPDATES: "1" }, fetch: fetchImpl }),
    ).toBeNull();
    expect(
      createJiraNotifier({
        env: { JIRA_CHAT_UPDATES: "1", DISCORD_WEBHOOK_URL: "  ", SLACK_WEBHOOK_URL: "" },
        fetch: fetchImpl,
      }),
    ).toBeNull();
  });

  it("builds a notifier with only one webhook set and posts to it alone", async () => {
    const discord = fakeFetch([{ status: 200 }]);
    const onlyDiscord = createJiraNotifier({
      env: { JIRA_CHAT_UPDATES: "1", DISCORD_WEBHOOK_URL: DISCORD_URL },
      fetch: discord.fetch,
    });
    expect(onlyDiscord).not.toBeNull();
    await expect(onlyDiscord?.notify("line")).resolves.toBe(true);
    expect(discord.requests).toHaveLength(1);
    expect(discord.requests[0]?.url).toBe(DISCORD_URL);

    const slack = fakeFetch([{ status: 200 }]);
    const onlySlack = createJiraNotifier({
      env: { JIRA_CHAT_UPDATES: "1", SLACK_WEBHOOK_URL: SLACK_URL },
      fetch: slack.fetch,
    });
    expect(onlySlack).not.toBeNull();
    await expect(onlySlack?.notify("line")).resolves.toBe(true);
    expect(slack.requests).toHaveLength(1);
    expect(slack.requests[0]?.url).toBe(SLACK_URL);
  });
});

describe("createJiraNotifier.notify", () => {
  it("posts the content body to Discord and the text body to Slack", async () => {
    const fake = fakeFetch([{ status: 200 }, { status: 200 }]);
    const notifier = createJiraNotifier({ env: ENV, fetch: fake.fetch });
    expect(notifier).not.toBeNull();
    const line = "🎫 LAZ-7 Fix the flaky test → In Progress · Tirion";
    await expect(notifier?.notify(line)).resolves.toBe(true);

    expect(fake.requests).toHaveLength(2);
    const [discordRequest, slackRequest] = fake.requests;
    expect(discordRequest?.url).toBe(DISCORD_URL);
    expect(discordRequest?.method).toBe("POST");
    expect(discordRequest?.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(discordRequest?.body ?? "{}")).toEqual({ content: line });
    expect(slackRequest?.url).toBe(SLACK_URL);
    expect(slackRequest?.method).toBe("POST");
    expect(JSON.parse(slackRequest?.body ?? "{}")).toEqual({ text: line });
  });

  it("returns false when one webhook fails and still posts to the other", async () => {
    const fake = fakeFetch([{ status: 500 }, { status: 200 }]);
    const notifier = createJiraNotifier({ env: ENV, fetch: fake.fetch });
    await expect(notifier?.notify("line")).resolves.toBe(false);
    expect(fake.requests).toHaveLength(2);
  });

  it("returns false without throwing or logging when a webhook's fetch rejects", async () => {
    const logs = vi.spyOn(console, "log");
    const errors = vi.spyOn(console, "error");
    const warns = vi.spyOn(console, "warn");
    const fake = fakeFetch([{ error: new Error(`fetch failed for ${SLACK_URL}`) }, { status: 200 }]);
    const notifier = createJiraNotifier({ env: ENV, fetch: fake.fetch });
    await expect(notifier?.notify("line")).resolves.toBe(false);
    // The URL rides along in the underlying error but must never surface:
    // no thrown error, no log line, no return text carries it.
    for (const spy of [logs, errors, warns]) {
      for (const call of spy.mock.calls) {
        expect(call.join(" ")).not.toContain(SLACK_URL);
        expect(call.join(" ")).not.toContain(DISCORD_URL);
      }
    }
  });

  it("aborts a webhook that does not answer within 10 seconds", async () => {
    vi.useFakeTimers();
    const fake = fakeFetch([{ hang: true }, { status: 200 }]);
    const notifier = createJiraNotifier({ env: ENV, fetch: fake.fetch });
    const result = notifier?.notify("line");
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toBe(false);
  });
});

describe("formatLine", () => {
  it("gives the exact move line", () => {
    expect(
      formatLine("moved", {
        key: "LAZ-7",
        summary: "Fix the flaky test",
        status: "In Progress",
        agent: "tirion",
      }),
    ).toBe("🎫 LAZ-7 Fix the flaky test → In Progress · Tirion");
  });

  it("gives the exact creation line", () => {
    expect(
      formatLine("created", {
        key: "LAZ-7",
        summary: "Fix the flaky test",
        agent: "omega",
      }),
    ).toBe("🆕 LAZ-7 Fix the flaky test · planned by Omega");
  });

  it("maps every agent to its display name", () => {
    const cases: Array<["omega" | "tirion" | "sonarqube" | "human", string]> = [
      ["omega", "Omega"],
      ["tirion", "Tirion"],
      ["sonarqube", "SonarQube"],
      ["human", "a person"],
    ];
    for (const [agent, display] of cases) {
      expect(
        formatLine("moved", { key: "LAZ-1", summary: "Do the thing", status: "Done", agent }),
      ).toBe(`🎫 LAZ-1 Do the thing → Done · ${display}`);
    }
  });

  it("ignores status and agent on creation lines", () => {
    expect(
      formatLine("created", {
        key: "LAZ-7",
        summary: "Fix the flaky test",
        status: "Done",
        agent: "human",
      }),
    ).toBe("🆕 LAZ-7 Fix the flaky test · planned by Omega");
  });

  it("leaves out the arrow when a moved line has no status", () => {
    expect(
      formatLine("moved", { key: "LAZ-7", summary: "Fix the flaky test", agent: "omega" }),
    ).toBe("🎫 LAZ-7 Fix the flaky test · Omega");
  });

  it("keeps the line to a single line", () => {
    const line = formatLine("moved", {
      key: "LAZ-7",
      summary: "Fix the\nflaky\ttest",
      status: "In\nProgress",
      agent: "tirion",
    });
    expect(line).toBe("🎫 LAZ-7 Fix the flaky test → In Progress · Tirion");
    expect(line).not.toMatch(/[\n\r]/);
  });

  it("cuts the line to at most 200 characters", () => {
    const line = formatLine("moved", {
      key: "LAZ-7",
      summary: "x".repeat(500),
      status: "Done",
      agent: "sonarqube",
    });
    const chars = Array.from(line);
    expect(chars.length).toBeLessThanOrEqual(200);
    expect(chars.length).toBe(200);
    expect(line.startsWith("🎫 LAZ-7 ")).toBe(true);
  });
});
