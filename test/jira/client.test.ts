import { describe, expect, it, vi } from "vitest";
import { createJiraClient } from "../../src/jira/client.js";

interface CapturedRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}

interface FakeAnswer {
  status?: number;
  /** A JSON body, a raw string, or null for an empty answer (204/202). */
  body?: unknown;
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
    const answer = queue.shift() ?? { status: 200, body: {} };
    const status = answer.status ?? 200;
    if (answer.body === null || answer.body === undefined) {
      if (status === 204 || status === 205 || status === 304) return new Response(null, { status });
      return new Response("", { status });
    }
    const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
    return new Response(text, { status, headers: { "Content-Type": "application/json" } });
  });
  return { fetch: fetchImpl as unknown as typeof fetch, requests };
}

const BASE_URL = "https://example.atlassian.net";
const EMAIL = "night-crew@example.com";
const TOKEN = "atlassian_api_token_secret";

const ENV: NodeJS.ProcessEnv = {
  JIRA_BASE_URL: BASE_URL,
  JIRA_EMAIL: EMAIL,
  JIRA_API_TOKEN: TOKEN,
  JIRA_PROJECT_KEY: "LAZ",
};

/** The Basic header value the client must send for the test credentials. */
function expectedAuthHeader(): string {
  return `Basic ${Buffer.from(`${EMAIL}:${TOKEN}`, "utf8").toString("base64")}`;
}

/** A client wired to the full test environment and a queued fetch fake. */
function makeClient(answers: FakeAnswer[] = [], env: NodeJS.ProcessEnv = ENV) {
  const fake = fakeFetch(answers);
  const client = createJiraClient({ env, fetch: fake.fetch });
  if (!client) throw new Error("client should exist with the given environment");
  return { client, ...fake };
}

describe("createJiraClient settings", () => {
  it("returns null when JIRA_BASE_URL is missing", () => {
    const client = createJiraClient({
      env: { JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: TOKEN },
      fetch: fakeFetch([]).fetch,
    });
    expect(client).toBeNull();
  });

  it("returns null when JIRA_EMAIL is missing", () => {
    const client = createJiraClient({
      env: { JIRA_BASE_URL: BASE_URL, JIRA_API_TOKEN: TOKEN },
      fetch: fakeFetch([]).fetch,
    });
    expect(client).toBeNull();
  });

  it("returns null when JIRA_API_TOKEN is missing", () => {
    const client = createJiraClient({
      env: { JIRA_BASE_URL: BASE_URL, JIRA_EMAIL: EMAIL },
      fetch: fakeFetch([]).fetch,
    });
    expect(client).toBeNull();
  });

  it("returns null when a setting is blank", () => {
    const fetchImpl = fakeFetch([]).fetch;
    expect(
      createJiraClient({ env: { JIRA_BASE_URL: "  ", JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: TOKEN }, fetch: fetchImpl }),
    ).toBeNull();
    expect(
      createJiraClient({ env: { JIRA_BASE_URL: BASE_URL, JIRA_EMAIL: "", JIRA_API_TOKEN: TOKEN }, fetch: fetchImpl }),
    ).toBeNull();
    expect(
      createJiraClient({ env: { JIRA_BASE_URL: BASE_URL, JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: "  " }, fetch: fetchImpl }),
    ).toBeNull();
  });

  it("does not call fetch when a setting is missing", async () => {
    const fake = fakeFetch([]);
    const client = createJiraClient({ env: { JIRA_EMAIL: EMAIL }, fetch: fake.fetch });
    expect(client).toBeNull();
    expect(fake.requests).toHaveLength(0);
  });

  it("sends Basic auth built from the email and the token", async () => {
    const { client, requests } = makeClient([{ body: { issues: [] } }]);
    await client.findIssueByLabel("night");
    expect(requests[0]?.headers.Authorization).toBe(expectedAuthHeader());
  });

  it("strips a trailing slash from JIRA_BASE_URL", async () => {
    const { client, requests } = makeClient(
      [{ body: { issues: [] } }],
      { ...ENV, JIRA_BASE_URL: `${BASE_URL}/` },
    );
    await client.findIssueByLabel("night");
    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/search/jql`);
  });

  it("defaults the project key to LAZ when JIRA_PROJECT_KEY is unset", async () => {
    const { client, requests } = makeClient(
      [{ body: { issues: [] } }],
      { JIRA_BASE_URL: BASE_URL, JIRA_EMAIL: EMAIL, JIRA_API_TOKEN: TOKEN },
    );
    await client.findIssueByLabel("night");
    expect(JSON.parse(requests[0]?.body ?? "{}").jql).toBe(
      'project = "LAZ" AND labels = "night"',
    );
  });
});

describe("createJiraClient findIssueByLabel", () => {
  it("searches by label and maps the first issue", async () => {
    const { client, requests } = makeClient([
      {
        body: {
          issues: [
            {
              key: "LAZ-7",
              fields: { status: { name: "In Review" }, labels: ["night", "urgent"] },
            },
          ],
        },
      },
    ]);

    const issue = await client.findIssueByLabel("night");

    expect(issue).toEqual({ key: "LAZ-7", status: "In Review", labels: ["night", "urgent"] });
    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/search/jql`);
    expect(requests[0]?.method).toBe("POST");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      jql: 'project = "LAZ" AND labels = "night"',
      fields: ["status", "labels"],
      maxResults: 1,
    });
  });

  it("returns null when no issue carries the label", async () => {
    const { client } = makeClient([{ body: { issues: [] } }]);
    await expect(client.findIssueByLabel("night")).resolves.toBeNull();
  });
});

describe("createJiraClient createIssue", () => {
  it("files a Task issue with an ADF description and returns its key", async () => {
    const { client, requests } = makeClient([{ body: { id: "10001", key: "LAZ-9" } }]);

    const key = await client.createIssue({
      summary: "Night triage found a failing test",
      description: "First line\nSecond line",
      labels: ["night", "triage"],
    });

    expect(key).toBe("LAZ-9");
    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/issue`);
    expect(requests[0]?.method).toBe("POST");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      fields: {
        project: { key: "LAZ" },
        summary: "Night triage found a failing test",
        description: {
          type: "doc",
          version: 1,
          content: [
            { type: "paragraph", content: [{ type: "text", text: "First line" }] },
            { type: "paragraph", content: [{ type: "text", text: "Second line" }] },
          ],
        },
        labels: ["night", "triage"],
        issuetype: { name: "Task" },
      },
    });
  });

  it("cuts the summary to 250 characters", async () => {
    const { client, requests } = makeClient([{ body: { key: "LAZ-10" } }]);

    await client.createIssue({ summary: "x".repeat(300), description: "d", labels: [] });

    const body = JSON.parse(requests[0]?.body ?? "{}") as { fields: { summary: string } };
    expect(body.fields.summary).toHaveLength(250);
    expect(body.fields.summary).toBe("x".repeat(250));
  });
});

describe("createJiraClient transitionTo", () => {
  const TRANSITIONS = {
    transitions: [
      { id: "11", name: "Start Progress", to: { name: "In Progress" } },
      { id: "21", name: "Close Issue", to: { name: "Gate" } },
    ],
  };

  it("matches the status name ignoring case and posts the transition", async () => {
    const { client, requests } = makeClient([{ body: TRANSITIONS }, { status: 204, body: null }]);

    await expect(client.transitionTo("LAZ-7", "gate")).resolves.toBe(true);

    expect(requests[0]?.method).toBe("GET");
    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/issue/LAZ-7/transitions`);
    expect(requests[1]?.method).toBe("POST");
    expect(requests[1]?.url).toBe(`${BASE_URL}/rest/api/3/issue/LAZ-7/transitions`);
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({ transition: { id: "21" } });
  });

  it("returns false and posts nothing when no transition leads to the status", async () => {
    const { client, requests } = makeClient([{ body: TRANSITIONS }]);

    await expect(client.transitionTo("LAZ-7", "Done")).resolves.toBe(false);

    expect(requests).toHaveLength(1);
  });
});

describe("createJiraClient setLabels", () => {
  it("replaces the labels with a PUT", async () => {
    const { client, requests } = makeClient([{ status: 204, body: null }]);

    await client.setLabels("LAZ-7", ["night", "done"]);

    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/issue/LAZ-7`);
    expect(requests[0]?.method).toBe("PUT");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      fields: { labels: ["night", "done"] },
    });
  });
});

describe("createJiraClient assign", () => {
  it("puts the account id on the issue's assignee endpoint", async () => {
    const { client, requests } = makeClient([{ status: 204, body: null }]);

    await client.assign("LAZ-7", "5b10ac8d82e5f");

    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/issue/LAZ-7/assignee`);
    expect(requests[0]?.method).toBe("PUT");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ accountId: "5b10ac8d82e5f" });
  });
});

describe("createJiraClient addComment", () => {
  it("posts an ADF comment body", async () => {
    const { client, requests } = makeClient([{ status: 204, body: null }]);

    await client.addComment("LAZ-7", "Gate passed");

    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/issue/LAZ-7/comment`);
    expect(requests[0]?.method).toBe("POST");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      body: {
        type: "doc",
        version: 1,
        content: [{ type: "paragraph", content: [{ type: "text", text: "Gate passed" }] }],
      },
    });
  });

  it("cuts the comment text to 1000 characters", async () => {
    const { client, requests } = makeClient([{ status: 204, body: null }]);

    await client.addComment("LAZ-7", "y".repeat(1200));

    const body = JSON.parse(requests[0]?.body ?? "{}") as {
      body: { content: Array<{ content: Array<{ text: string }> }> };
    };
    expect(body.body.content[0]?.content[0]?.text).toHaveLength(1000);
  });
});

describe("createJiraClient remoteLink", () => {
  it("posts the object url and title to the remotelink endpoint", async () => {
    const { client, requests } = makeClient([{ status: 204, body: null }]);

    await client.remoteLink("LAZ-7", "https://github.com/lazarus/repo/issues/41", "GitHub issue #41");

    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe(`${BASE_URL}/rest/api/3/issue/LAZ-7/remotelink`);
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({
      object: { url: "https://github.com/lazarus/repo/issues/41", title: "GitHub issue #41" },
    });
    expect(requests[0]?.headers.Authorization).toBe(expectedAuthHeader());
  });

  it("throws an error with the method, path and status only", async () => {
    const { client } = makeClient([{ status: 500, body: { message: "boom" } }]);

    await expect(client.remoteLink("LAZ-7", "https://github.com/x/1", "GitHub issue #1")).rejects.toThrow(
      "Jira API POST /rest/api/3/issue/LAZ-7/remotelink failed with status 500",
    );
  });
});

describe("createJiraClient errors", () => {
  it("throws an error with the method, path and status only, never the credentials", async () => {
    const { client } = makeClient([{ status: 401, body: { message: "Unauthorized" } }]);

    const caught = await client.findIssueByLabel("night").catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("/rest/api/3/search/jql");
    expect(message).toContain("401");
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain(EMAIL);
    expect(message).not.toContain(expectedAuthHeader());
    expect(message).not.toContain(expectedAuthHeader().slice("Basic ".length));
  });
});

describe("createJiraClient request timeout", () => {
  it("aborts a request that never answers after 10 seconds", async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi.fn((_url: unknown, init: RequestInit | undefined) => {
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            reject(new Error("This operation was aborted"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => reject(new Error("This operation was aborted")),
            { once: true },
          );
        });
      });
      const client = createJiraClient({ env: ENV, fetch: fetchImpl as unknown as typeof fetch });
      if (!client) throw new Error("client should exist with the full environment");

      const outcome = client.findIssueByLabel("night").then(
        () => "resolved",
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(10_000);

      expect(await outcome).toBeInstanceOf(Error);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});