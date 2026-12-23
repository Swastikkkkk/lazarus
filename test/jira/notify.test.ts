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
  /** Response headers, like a Retry-After on a 429. */
  headers?: Record<string, string>;
  /** A JSON body to answer with; defaults to {"ok":true}. */
  body?: unknown;
  /** A raw text body that is not JSON, for bodies that fail to parse. */
  rawBody?: string;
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
    const text = answer.rawBody ?? JSON.stringify(answer.body ?? { ok: true });
    return new Response(text, { status, headers: answer.headers });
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
    const line =
      "🔧 [Fix the flaky test](https://g.h/7) · Tirion is on it · [LAZ-7](https://j.k/LAZ-7)";
    await expect(notifier?.notify(line)).resolves.toBe(true);

    expect(fake.requests).toHaveLength(2);
    const [discordRequest, slackRequest] = fake.requests;
    expect(discordRequest?.url).toBe(DISCORD_URL);
    expect(discordRequest?.method).toBe("POST");
    expect(discordRequest?.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(discordRequest?.body ?? "{}")).toEqual({
      content:
        "🔧 [Fix the flaky test](<https://g.h/7>) · Tirion is on it · [LAZ-7](<https://j.k/LAZ-7>)",
      flags: 4,
    });
    expect(slackRequest?.url).toBe(SLACK_URL);
    expect(slackRequest?.method).toBe("POST");
    expect(JSON.parse(slackRequest?.body ?? "{}")).toEqual({
      text: "🔧 <https://g.h/7|Fix the flaky test> · Tirion is on it · <https://j.k/LAZ-7|LAZ-7>",
      unfurl_links: false,
      unfurl_media: false,
    });
  });

  it("returns false when one webhook fails and still posts to the other", async () => {
    const sleeps: number[] = [];
    // Discord's 500 fails all three tries; Slack's 200 answers every line.
    const fake = fakeFetch([{ status: 500 }, { status: 200 }, { status: 500 }, { status: 500 }]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(notifier?.notify("line")).resolves.toBe(false);
    // The default backoff stands between the failed tries: 1 then 2 seconds.
    expect(sleeps).toEqual([1000, 2000]);
    // Slack still got its line: one request to Slack, three failed tries to Discord.
    expect(fake.requests).toHaveLength(4);
    expect(fake.requests[1]?.url).toBe(SLACK_URL);
    expect(notifier?.lastFailures()).toEqual(["Discord post failed with status 500 after 3 tries"]);
  });

  it("returns false without throwing or logging when a webhook's fetch rejects", async () => {
    const logs = vi.spyOn(console, "log");
    const errors = vi.spyOn(console, "error");
    const warns = vi.spyOn(console, "warn");
    const fake = fakeFetch([
      { error: new Error(`fetch failed for ${SLACK_URL}`) },
      { status: 200 },
      { error: new Error("still down") },
      { error: new Error("still down") },
    ]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async () => {},
    });
    await expect(notifier?.notify("line")).resolves.toBe(false);
    // The failure text carries no status and, above all, no URL.
    expect(notifier?.lastFailures()).toEqual(["Discord post failed after 3 tries"]);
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
    // Both webhooks hang on every try: three tries each, aborting at 10
    // seconds, with the default 1 and 2 second waits between the tries.
    const fake = fakeFetch([
      { hang: true },
      { hang: true },
      { hang: true },
      { hang: true },
      { hang: true },
      { hang: true },
    ]);
    const notifier = createJiraNotifier({ env: ENV, fetch: fake.fetch });
    const result = notifier?.notify("line");
    await vi.advanceTimersByTimeAsync(33_000);
    await expect(result).resolves.toBe(false);
    expect(fake.requests).toHaveLength(6);
  });
});

describe("createJiraNotifier retries and order", () => {
  const noWait = async (): Promise<void> => {};

  it("posts one at a time per webhook, in the order notify was called", async () => {
    const order: string[] = [];
    const inFlight = new Map<string, number>();
    let maxPerWebhook = 0;
    const fetchImpl = vi.fn(async (url: unknown, init: RequestInit | undefined) => {
      const webhook = String(url) === DISCORD_URL ? "discord" : "slack";
      const now = (inFlight.get(webhook) ?? 0) + 1;
      inFlight.set(webhook, now);
      if (now > maxPerWebhook) maxPerWebhook = now;
      await new Promise((resolve) => setTimeout(resolve, 5));
      const body = JSON.parse(init?.body ?? "{}") as { content?: string; text?: string };
      order.push(`${webhook}:${body.content ?? body.text ?? ""}`);
      inFlight.set(webhook, now - 1);
      return new Response("{}", { status: 200 });
    });
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fetchImpl as unknown as typeof fetch,
      sleep: noWait,
    });
    await Promise.all(["a", "b", "c"].map((line) => notifier?.notify(line)));
    const discordOrder = order.filter((entry) => entry.startsWith("discord:"));
    const slackOrder = order.filter((entry) => entry.startsWith("slack:"));
    expect(discordOrder).toEqual(["discord:a", "discord:b", "discord:c"]);
    expect(slackOrder).toEqual(["slack:a", "slack:b", "slack:c"]);
    // One at a time per webhook, while the two webhooks run beside each other.
    expect(maxPerWebhook).toBe(1);
    expect(order).toHaveLength(6);
  });

  it("does not let one slow webhook hold up the other", async () => {
    let releaseDiscord: (() => void) | undefined;
    const discordGate = new Promise<void>((resolve) => {
      releaseDiscord = resolve;
    });
    const slackRequests: string[] = [];
    const fetchImpl = vi.fn(async (url: unknown) => {
      if (String(url) === DISCORD_URL) {
        await discordGate;
        return new Response("{}", { status: 200 });
      }
      slackRequests.push(String(url));
      return new Response("{}", { status: 200 });
    });
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fetchImpl as unknown as typeof fetch,
      sleep: noWait,
    });
    const first = notifier?.notify("a");
    // Slack posts while Discord still waits for its gate: the chains are separate.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(slackRequests).toEqual([SLACK_URL]);
    releaseDiscord?.();
    await expect(first).resolves.toBe(true);
  });

  it("waits the Retry-After header after a 429 and then succeeds", async () => {
    const sleeps: number[] = [];
    const fake = fakeFetch([
      { status: 429, headers: { "retry-after": "2" } },
      { status: 200 },
      { status: 200 },
    ]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(notifier?.notify("line")).resolves.toBe(true);
    // Discord's 429 waited its own 2 seconds, then its second try succeeded.
    expect(sleeps).toEqual([2000]);
    expect(fake.requests.map((request) => request.url)).toEqual([
      DISCORD_URL,
      SLACK_URL,
      DISCORD_URL,
    ]);
    expect(notifier?.lastFailures()).toEqual([]);
  });

  it("waits Discord's retry_after body field after a 429 and then succeeds", async () => {
    const sleeps: number[] = [];
    const fake = fakeFetch([
      { status: 429, body: { retry_after: 3 } },
      { status: 200 },
      { status: 200 },
    ]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(notifier?.notify("line")).resolves.toBe(true);
    expect(sleeps).toEqual([3000]);
    expect(fake.requests).toHaveLength(3);
    expect(notifier?.lastFailures()).toEqual([]);
  });

  it("caps a long Retry-After wait at 10 seconds", async () => {
    const sleeps: number[] = [];
    const fake = fakeFetch([
      { status: 429, headers: { "retry-after": "60" } },
      { status: 200 },
      { status: 200 },
    ]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(notifier?.notify("line")).resolves.toBe(true);
    expect(sleeps).toEqual([10_000]);
  });

  it("falls back to the default backoff when a 429 carries no usable wait", async () => {
    const sleeps: number[] = [];
    const fake = fakeFetch([
      // A 429 whose body does not parse at all.
      { status: 429, rawBody: "rate limited" },
      { status: 200 },
      { status: 200 },
      // A 429 whose header is not a number and whose body has no retry_after.
      { status: 429, headers: { "retry-after": "soon" }, body: { message: "slow down" } },
      { status: 200 },
      { status: 200 },
      // A 429 whose retry_after is negative.
      { status: 429, body: { retry_after: -1 } },
      { status: 200 },
      { status: 200 },
    ]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(notifier?.notify("line")).resolves.toBe(true);
    await expect(notifier?.notify("line")).resolves.toBe(true);
    await expect(notifier?.notify("line")).resolves.toBe(true);
    // No usable Retry-After anywhere: the 1-second wait stands on every try.
    expect(sleeps).toEqual([1000, 1000, 1000]);
  });

  it("tries a 404 once and does not retry it", async () => {
    const sleeps: number[] = [];
    const fake = fakeFetch([{ status: 404 }, { status: 200 }]);
    const notifier = createJiraNotifier({
      env: ENV,
      fetch: fake.fetch,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    await expect(notifier?.notify("line")).resolves.toBe(false);
    // Discord's 404 is not retried: one try, no sleep; Slack answered fine.
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.url).toBe(DISCORD_URL);
    expect(sleeps).toEqual([]);
    expect(notifier?.lastFailures()).toEqual(["Discord post failed with status 404 after 1 try"]);
    // lastFailures hands the texts out once and clears them.
    expect(notifier?.lastFailures()).toEqual([]);
  });
});

describe("formatLine", () => {
  it("gives the exact created line with the GitHub issue and ticket links", () => {
    expect(
      formatLine("created", {
        key: "KAN-34",
        summary: "Upgrade uuid safely (J06)",
        agent: "omega",
        url: "https://g.h/18",
        ticketUrl: "https://j.k/KAN-34",
      }),
    ).toBe(
      "🆕 [Upgrade uuid safely](https://g.h/18) · Omega planned it · [KAN-34](https://j.k/KAN-34)",
    );
  });

  it("gives the exact Done line with the merged link", () => {
    expect(
      formatLine("moved", {
        key: "KAN-34",
        summary: "Upgrade uuid safely (J06)",
        status: "Done",
        agent: "omega",
        url: "https://g.h/18",
        ticketUrl: "https://j.k/KAN-34",
        commitUrl: "https://g.h/c/1",
      }),
    ).toBe(
      "✅ [Upgrade uuid safely](https://g.h/18) · [merged](https://g.h/c/1) · [KAN-34](https://j.k/KAN-34)",
    );
  });

  it("gives the exact line with no url at all", () => {
    expect(
      formatLine("moved", {
        key: "KAN-34",
        summary: "Upgrade uuid safely (J06)",
        status: "In Progress",
        agent: "tirion",
      }),
    ).toBe("🔧 Upgrade uuid safely · Tirion is on it · KAN-34");
  });

  it("maps every status to its emoji and words, compared without case", () => {
    const cases: Array<[string, string, string]> = [
      ["In Progress", "🔧", "Tirion is on it"],
      ["Gate", "🔍", "SonarQube is checking"],
      ["Done", "✅", "merged"],
      ["Needs a person", "🙋", "needs you"],
      ["No safe fix", "🛑", "no safe fix, left alone"],
    ];
    for (const [status, emoji, words] of cases) {
      expect(
        formatLine("moved", { key: "LAZ-1", summary: "Do the thing", status, agent: "tirion" }),
      ).toBe(`${emoji} Do the thing · ${words} · LAZ-1`);
      expect(
        formatLine("moved", {
          key: "LAZ-1",
          summary: "Do the thing",
          status: status.toLowerCase(),
          agent: "tirion",
        }),
      ).toBe(`${emoji} Do the thing · ${words} · LAZ-1`);
    }
  });

  it("links the merged words only when a commit url is set", () => {
    expect(
      formatLine("moved", {
        key: "KAN-34",
        summary: "Upgrade uuid safely",
        status: "done",
        agent: "omega",
        commitUrl: "https://g.h/c/1",
      }),
    ).toBe("✅ Upgrade uuid safely · [merged](https://g.h/c/1) · KAN-34");
  });

  it("says already fixed in place of merged when the ticket was already done", () => {
    expect(
      formatLine("moved", {
        key: "KAN-34",
        summary: "Upgrade uuid safely",
        status: "Done",
        agent: "omega",
        alreadyDone: true,
      }),
    ).toBe("✅ Upgrade uuid safely · already fixed · KAN-34");
    expect(
      formatLine("moved", {
        key: "KAN-34",
        summary: "Upgrade uuid safely",
        status: "Done",
        agent: "omega",
        alreadyDone: false,
      }),
    ).toBe("✅ Upgrade uuid safely · merged · KAN-34");
  });

  it("posts 🎫 and the status text itself for an unknown status", () => {
    expect(
      formatLine("moved", {
        key: "LAZ-1",
        summary: "Do the thing",
        status: "To Do",
        agent: "omega",
      }),
    ).toBe("🎫 Do the thing · To Do · LAZ-1");
  });

  it("leaves the words and one separator out when the status is empty", () => {
    expect(
      formatLine("moved", { key: "LAZ-1", summary: "Do the thing", status: "", agent: "omega" }),
    ).toBe("🎫 Do the thing · LAZ-1");
    expect(
      formatLine("moved", { key: "LAZ-1", summary: "Do the thing", agent: "omega" }),
    ).toBe("🎫 Do the thing · LAZ-1");
  });

  it("ignores status and agent on creation lines", () => {
    expect(
      formatLine("created", {
        key: "LAZ-7",
        summary: "Fix the flaky test",
        status: "Done",
        agent: "human",
      }),
    ).toBe("🆕 Fix the flaky test · Omega planned it · LAZ-7");
  });

  it("drops only a trailing job id from the title", () => {
    expect(
      formatLine("moved", {
        key: "LAZ-1",
        summary: "Upgrade uuid safely (J06) and keep the rest",
        status: "Done",
        agent: "omega",
      }),
    ).toBe("✅ Upgrade uuid safely (J06) and keep the rest · merged · LAZ-1");
    expect(
      formatLine("moved", {
        key: "LAZ-1",
        summary: "Fix the bug (J07)",
        status: "Done",
        agent: "omega",
      }),
    ).toBe("✅ Fix the bug · merged · LAZ-1");
    // The summary is trimmed before the job id is cut, so trailing spaces go with it.
    expect(
      formatLine("moved", {
        key: "LAZ-1",
        summary: "Fix the bug (J07)  ",
        status: "Done",
        agent: "omega",
      }),
    ).toBe("✅ Fix the bug · merged · LAZ-1");
  });

  it("cuts the title to 60 characters with ... when it is longer", () => {
    const line = formatLine("moved", {
      key: "LAZ-1",
      summary: "x".repeat(70),
      status: "Done",
      agent: "sonarqube",
    });
    expect(line).toBe(`✅ ${"x".repeat(57)}... · merged · LAZ-1`);
    const title = line.slice("✅ ".length, line.indexOf(" · merged"));
    expect(Array.from(title).length).toBe(60);
  });

  it("keeps a title of exactly 60 characters uncut", () => {
    const line = formatLine("moved", {
      key: "LAZ-1",
      summary: "y".repeat(60),
      status: "Done",
      agent: "sonarqube",
    });
    expect(line).toBe(`✅ ${"y".repeat(60)} · merged · LAZ-1`);
  });

  it("keeps the line to a single line", () => {
    const line = formatLine("moved", {
      key: "LAZ-7",
      summary: "Fix the\nflaky\ttest",
      status: "In\nProgress",
      agent: "tirion",
    });
    expect(line).toBe("🔧 Fix the flaky test · Tirion is on it · LAZ-7");
    expect(line).not.toMatch(/[\n\r]/);
  });

  it("links the title to the ticket url when there is no GitHub issue url", () => {
    expect(
      formatLine("moved", {
        key: "LAZ-1",
        summary: "Do the thing",
        status: "Gate",
        agent: "sonarqube",
        ticketUrl: "https://j.k/LAZ-1",
      }),
    ).toBe(
      "🔍 [Do the thing](https://j.k/LAZ-1) · SonarQube is checking · [LAZ-1](https://j.k/LAZ-1)",
    );
  });

  it("prefers the GitHub issue url over the ticket url for the title", () => {
    expect(
      formatLine("moved", {
        key: "LAZ-1",
        summary: "Do the thing",
        status: "Gate",
        agent: "sonarqube",
        url: "https://g.h/1",
        ticketUrl: "https://j.k/LAZ-1",
      }),
    ).toBe(
      "🔍 [Do the thing](https://g.h/1) · SonarQube is checking · [LAZ-1](https://j.k/LAZ-1)",
    );
  });
});
