import { describe, expect, it, vi } from "vitest";
import { createIssueTracker } from "../../src/jira/issues.js";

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

const REPO = "acme/issues-patient";
const TOKEN = "ghp_secret_token";
const ISSUES_PATH = `/repos/${REPO}/issues`;
const SEARCH_URL =
  `https://api.github.com${ISSUES_PATH}?labels=night-job&state=all&per_page=100`;

const ENV: NodeJS.ProcessEnv = {
  LAZARUS_ISSUES_REPO: REPO,
  GITHUB_TOKEN: TOKEN,
};

/** A tracker wired to the full test environment and a queued fetch fake. */
function makeTracker(answers: FakeAnswer[] = [], env: NodeJS.ProcessEnv = ENV) {
  const fake = fakeFetch(answers);
  const tracker = createIssueTracker({ env, fetch: fake.fetch });
  if (!tracker) throw new Error("tracker should exist with the given environment");
  return { tracker, ...fake };
}

describe("createIssueTracker settings", () => {
  it("returns null when LAZARUS_ISSUES_REPO is missing", () => {
    const tracker = createIssueTracker({
      env: { GITHUB_TOKEN: TOKEN },
      fetch: fakeFetch([]).fetch,
    });
    expect(tracker).toBeNull();
  });

  it("returns null when GITHUB_TOKEN is missing", () => {
    const tracker = createIssueTracker({
      env: { LAZARUS_ISSUES_REPO: REPO },
      fetch: fakeFetch([]).fetch,
    });
    expect(tracker).toBeNull();
  });

  it("returns null when a setting is blank", () => {
    const fetchImpl = fakeFetch([]).fetch;
    expect(
      createIssueTracker({ env: { LAZARUS_ISSUES_REPO: "  ", GITHUB_TOKEN: TOKEN }, fetch: fetchImpl }),
    ).toBeNull();
    expect(
      createIssueTracker({ env: { LAZARUS_ISSUES_REPO: REPO, GITHUB_TOKEN: "" }, fetch: fetchImpl }),
    ).toBeNull();
  });

  it("does not call fetch when a setting is missing", () => {
    const fake = fakeFetch([]);
    const tracker = createIssueTracker({ env: { GITHUB_TOKEN: TOKEN }, fetch: fake.fetch });
    expect(tracker).toBeNull();
    expect(fake.requests).toHaveLength(0);
  });
});

describe("createIssueTracker openIssue", () => {
  it("files an issue with the Bearer token and returns its number and url", async () => {
    const { tracker, requests } = makeTracker([
      { status: 201, body: { id: 900, name: "night-job", color: "0e8a16" } },
      {
        status: 201,
        body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" },
      },
    ]);

    const issue = await tracker.openIssue({
      title: "Night job 17: fix the failing test",
      body: "Job details\nSecond line",
      labels: ["night-job"],
    });

    expect(issue).toEqual({
      number: 42,
      url: "https://github.com/acme/issues-patient/issues/42",
    });
    // The label is prepared in the repo before the issue itself is filed.
    expect(requests[0]?.url).toBe(`https://api.github.com/repos/${REPO}/labels`);
    expect(requests[0]?.method).toBe("POST");
    // GitHub's label API wants the color without the leading "#".
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ name: "night-job", color: "0e8a16" });
    expect(requests[1]?.url).toBe(`https://api.github.com${ISSUES_PATH}`);
    expect(requests[1]?.method).toBe("POST");
    expect(requests[1]?.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      title: "Night job 17: fix the failing test",
      body: "Job details\nSecond line",
      labels: ["night-job"],
    });
  });
});

describe("createIssueTracker comment", () => {
  it("posts the comment text to the issue's comments endpoint", async () => {
    const { tracker, requests } = makeTracker([{ status: 201, body: { id: 501 } }]);

    await tracker.comment(42, "Gate passed");

    expect(requests[0]?.url).toBe(`https://api.github.com${ISSUES_PATH}/42/comments`);
    expect(requests[0]?.method).toBe("POST");
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ body: "Gate passed" });
  });
});

describe("createIssueTracker close", () => {
  it("comments first, then closes the issue as completed", async () => {
    const { tracker, requests } = makeTracker([
      { status: 201, body: { id: 501 } },
      { status: 200, body: { number: 42, state: "closed" } },
    ]);

    await tracker.close(42, "Done for tonight");

    expect(requests).toHaveLength(2);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe(`https://api.github.com${ISSUES_PATH}/42/comments`);
    expect(JSON.parse(requests[0]?.body ?? "{}")).toEqual({ body: "Done for tonight" });
    expect(requests[1]?.method).toBe("PATCH");
    expect(requests[1]?.url).toBe(`https://api.github.com${ISSUES_PATH}/42`);
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({
      state: "closed",
      state_reason: "completed",
    });
  });
});

describe("createIssueTracker label", () => {
  it("adds the label through the issue's labels endpoint", async () => {
    const { tracker, requests } = makeTracker([
      { status: 201, body: { id: 900, name: "night-job", color: "0e8a16" } },
      { status: 200, body: ["night-job"] },
    ]);

    await tracker.label(42, "night-job");

    expect(requests).toHaveLength(2);
    // The label is prepared in the repo before the issue call that needs it.
    expect(requests[0]?.url).toBe(`https://api.github.com/repos/${REPO}/labels`);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[1]?.url).toBe(`https://api.github.com${ISSUES_PATH}/42/labels`);
    expect(requests[1]?.method).toBe("POST");
    expect(JSON.parse(requests[1]?.body ?? "{}")).toEqual({ labels: ["night-job"] });
  });
});

describe("createIssueTracker label preparation", () => {
  const LABELS_URL = `https://api.github.com/repos/${REPO}/labels`;

  function labelRequests(requests: CapturedRequest[]): CapturedRequest[] {
    return requests.filter((request) => request.url === LABELS_URL);
  }

  it("makes one label request when two issues open at once with the same label", async () => {
    const { tracker, requests } = makeTracker([
      { status: 201, body: { id: 900, name: "night-job", color: "0e8a16" } },
      { status: 201, body: { number: 41, html_url: "https://github.com/acme/issues-patient/issues/41" } },
      { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
    ]);

    const opened = await Promise.all([
      tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] }),
      tracker.openIssue({ title: "Two", body: "b", labels: ["night-job"] }),
    ]);

    expect(labelRequests(requests)).toHaveLength(1);
    expect(labelRequests(requests)[0]?.method).toBe("POST");
    expect(JSON.parse(labelRequests(requests)[0]?.body ?? "{}")).toEqual({
      name: "night-job",
      color: "0e8a16",
    });
    expect(opened.map((issue) => issue.number).sort()).toEqual([41, 42]);
    const issueRequests = requests.filter((request) => request.url === `https://api.github.com${ISSUES_PATH}`);
    expect(issueRequests).toHaveLength(2);
    expect(issueRequests.map((request) => JSON.parse(request.body ?? "{}").title).sort()).toEqual(["One", "Two"]);
  });

  it("remembers a 422 whose body says the label already exists", async () => {
    const { tracker, requests } = makeTracker([
      {
        status: 422,
        body: {
          message: "Validation Failed",
          errors: [{ resource: "Label", code: "already_exists", field: "color" }],
        },
      },
      { status: 201, body: { number: 41, html_url: "https://github.com/acme/issues-patient/issues/41" } },
      { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
    ]);

    const first = await tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] });
    const second = await tracker.openIssue({ title: "Two", body: "b", labels: ["night-job"] });

    expect(first.number).toBe(41);
    expect(second.number).toBe(42);
    // The "already exists" answer is kept: the next call does not ask again.
    expect(labelRequests(requests)).toHaveLength(1);
  });

  it("forgets a 422 that is not already_exists and retries the label on the next call", async () => {
    const { tracker, requests } = makeTracker([
      { status: 422, body: { message: "Validation Failed", errors: [{ resource: "Label", code: "invalid" }] } },
      { status: 201, body: { number: 41, html_url: "https://github.com/acme/issues-patient/issues/41" } },
      { status: 201, body: { id: 901, name: "night-job", color: "0e8a16" } },
      { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
    ]);

    const first = await tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] });
    const second = await tracker.openIssue({ title: "Two", body: "b", labels: ["night-job"] });

    // The issue still opens; the failed label is forgotten and retried.
    expect(first.number).toBe(41);
    expect(second.number).toBe(42);
    expect(labelRequests(requests)).toHaveLength(2);
  });

  it("treats a 422 whose body does not parse as a failure and retries the label", async () => {
    const { tracker, requests } = makeTracker([
      { status: 422, body: "<html>not json</html>" },
      { status: 201, body: { number: 41, html_url: "https://github.com/acme/issues-patient/issues/41" } },
      { status: 201, body: { id: 901, name: "night-job", color: "0e8a16" } },
      { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
    ]);

    const first = await tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] });
    const second = await tracker.openIssue({ title: "Two", body: "b", labels: ["night-job"] });

    expect(first.number).toBe(41);
    expect(second.number).toBe(42);
    expect(labelRequests(requests)).toHaveLength(2);
  });

  it("does not read a 422 body without an already_exists entry as the label existing", async () => {
    const bodies: unknown[] = [
      { message: "Validation Failed" },
      '"just a string"',
      { errors: "already_exists" },
      { errors: [null, "already_exists"] },
      { errors: [{ message: "Validation Failed" }] },
    ];
    for (const body of bodies) {
      const { tracker, requests } = makeTracker([
        { status: 422, body },
        { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
      ]);

      const issue = await tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] });

      // The label is not made sure, but the issue call still goes on.
      expect(issue.number).toBe(42);
      expect(labelRequests(requests)).toHaveLength(1);
    }
  });

  it("still opens the issue when preparing the label fails, and retries the label on the next call", async () => {
    const { tracker, requests } = makeTracker([
      { status: 500, body: { message: "Server Error" } },
      { status: 201, body: { number: 41, html_url: "https://github.com/acme/issues-patient/issues/41" } },
      { status: 201, body: { id: 901, name: "night-job", color: "0e8a16" } },
      { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
    ]);

    const first = await tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] });
    const second = await tracker.openIssue({ title: "Two", body: "b", labels: ["night-job"] });

    expect(first.number).toBe(41);
    expect(second.number).toBe(42);
    expect(labelRequests(requests)).toHaveLength(2);
  });

  it("asks GitHub for a label once across later calls", async () => {
    const { tracker, requests } = makeTracker([
      { status: 201, body: { id: 900, name: "night-job", color: "0e8a16" } },
      { status: 201, body: { number: 41, html_url: "https://github.com/acme/issues-patient/issues/41" } },
      { status: 201, body: { number: 42, html_url: "https://github.com/acme/issues-patient/issues/42" } },
    ]);

    await tracker.openIssue({ title: "One", body: "b", labels: ["night-job"] });
    await tracker.openIssue({ title: "Two", body: "b", labels: ["night-job"] });

    expect(labelRequests(requests)).toHaveLength(1);
  });
});

describe("createIssueTracker findIssueByMarker", () => {
  it("searches the night-job issues and finds the one whose body carries the marker", async () => {
    const { tracker, requests } = makeTracker([
      {
        body: [
          {
            number: 40,
            html_url: "https://github.com/acme/issues-patient/issues/40",
            title: "Old job",
            body: "carries job-16 only",
          },
          {
            number: 41,
            html_url: "https://github.com/acme/issues-patient/issues/41",
            title: "Night job 17",
            body: "carries marker job-17 in the body",
          },
        ],
      },
    ]);

    const issue = await tracker.findIssueByMarker("job-17");

    expect(issue).toEqual({
      number: 41,
      url: "https://github.com/acme/issues-patient/issues/41",
    });
    expect(requests[0]?.url).toBe(SEARCH_URL);
    expect(requests[0]?.method).toBe("GET");
  });

  it("finds the issue whose title carries the marker even when its body is null", async () => {
    const { tracker } = makeTracker([
      {
        body: [
          {
            number: 42,
            html_url: "https://github.com/acme/issues-patient/issues/42",
            title: "Night job 17: marker job-17",
            body: null,
          },
        ],
      },
    ]);

    await expect(tracker.findIssueByMarker("job-17")).resolves.toEqual({
      number: 42,
      url: "https://github.com/acme/issues-patient/issues/42",
    });
  });

  it("returns null when no issue carries the marker", async () => {
    const { tracker } = makeTracker([
      {
        body: [
          {
            number: 40,
            html_url: "https://github.com/acme/issues-patient/issues/40",
            title: "Old job",
            body: "carries job-16 only",
          },
        ],
      },
    ]);

    await expect(tracker.findIssueByMarker("job-17")).resolves.toBeNull();
  });

  it("returns null when the issue list is empty", async () => {
    const { tracker } = makeTracker([{ body: [] }]);

    await expect(tracker.findIssueByMarker("job-17")).resolves.toBeNull();
  });
});

describe("createIssueTracker errors", () => {
  it("throws an error with the method, path and status only, never the token", async () => {
    const { tracker } = makeTracker([{ status: 403, body: { message: "Forbidden" } }]);

    const caught = await tracker
      .openIssue({ title: "t", body: "b", labels: [] })
      .catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toContain("POST");
    expect(message).toContain(ISSUES_PATH);
    expect(message).toContain("403");
    expect(message).not.toContain(TOKEN);
    expect(message).not.toContain("Bearer");
    expect(message).not.toContain("Forbidden");
  });
});